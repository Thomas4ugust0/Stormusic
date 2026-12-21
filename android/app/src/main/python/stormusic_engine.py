import json
import math
import os
from pathlib import Path
from itertools import chain, islice
import re
import ssl
from concurrent.futures import Future
from threading import RLock, Thread
import time
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, Request, build_opener


VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
FILE_LIMIT = 64 * 1024**2
TOTAL_LIMIT = 512 * 1024**2
TRACK_LIMIT = 40
DAY = 86400
RETRY_DELAY = 5 * 60 * 1000


class EngineError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


class FormatUnavailable(EngineError):
    pass


class Quiet:
    def debug(self, *_): pass
    def warning(self, *_): pass
    def error(self, *_): pass


def milliseconds():
    return int(time.time() * 1000)


def valid_id(value):
    return isinstance(value, str) and VIDEO_ID.fullmatch(value)


def positive_number(value):
    return value if isinstance(value, (int, float)) and 0 < value < math.inf else 0


def text(value, limit=250):
    return value[:limit] if isinstance(value, str) else ""


def audio_url(url):
    parsed = urlsplit(url)
    return (parsed.scheme == "https" and (parsed.hostname or "").endswith(".googlevideo.com")
            and parsed.port in (None, 443) and parsed.username is None)


def source_loudness(value):
    return value if type(value) in (int, float) and -60 <= value <= 40 else None


def apply_source_loudness(video_id, responses, formats):
    levels = {}
    default = None
    for response in responses:
        if (response.get("videoDetails") or {}).get("videoId") != video_id:
            continue
        config = (response.get("playerConfig") or {}).get("audioConfig") or {}
        if default is None:
            default = source_loudness(config.get("loudnessDb"))
        for audio in (response.get("streamingData") or {}).get("adaptiveFormats") or ():
            level = source_loudness(audio.get("loudnessDb"))
            if level is not None:
                language = (audio.get("audioTrack") or {}).get("id", "").partition(".")[0]
                key = (str(audio.get("itag")), language, bool(audio.get("isDrc")))
                levels.setdefault(key, level)

    for fmt in formats:
        if fmt.get("vcodec") != "none":
            continue
        drc = "DRC" in (fmt.get("format_note") or "")
        language = fmt.get("language") or ""
        original = not language or (fmt.get("language_preference") or 0) > 0
        key = (fmt.get("format_id", "").partition("-")[0], language, drc)
        level = levels.get(key, default if original and not drc else None)
        if level is not None:
            fmt["stormusic_loudness_db"] = level


def youtube_audio_extractor():
    from yt_dlp.extractor.youtube import YoutubeIE as BaseYoutubeIE

    # Keep yt-dlp's extractor key. Read the player response already obtained by the
    # pinned extractor, so measuring a track never requires a second network request.
    class YoutubeIE(BaseYoutubeIE):
        def _list_formats(self, video_id, microformats, video_details, player_responses, player_url, duration=None):
            result = super()._list_formats(video_id, microformats, video_details, player_responses, player_url, duration)
            apply_source_loudness(video_id, player_responses, result[2])
            return result

    return YoutubeIE()


class AudioRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not audio_url(newurl):
            raise EngineError("Redirecionamento de áudio inválido.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_audio(source):
    import certifi

    context = ssl.create_default_context(cafile=certifi.where())
    return build_opener(HTTPSHandler(context=context), AudioRedirect()).open(
        Request(source["url"], headers=source["headers"]), timeout=20)


class Engine:
    def __init__(self, directory, quickjs):
        self.directory = Path(directory)
        self.directory.mkdir(exist_ok=True)
        self.quickjs = quickjs
        self.lock = RLock()
        self.resolving = {}
        self.state_path = self.directory / "library.json"
        self.tracks = {}
        self.removed = set()
        self.retired = {}
        self.repeat_days = 1
        self.plan = []
        self.last_run = 0
        self.run_status = ""
        self.current = None
        self.running = False
        self.cache = {}
        if self.state_path.exists():
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            self.tracks = state["tracks"]
            self.removed = set(state["removed"])
            self.retired = state.get("retired", {})
            self.repeat_days = state.get("repeatDays", 1)
            self.plan = state["plan"]
            self.last_run = state["lastRunAt"]
            self.run_status = state["lastRunStatus"]
        for partial in self.directory.glob("*.part"):
            partial.unlink()
        for target in chain(self.directory.glob("*.m4a"), self.directory.glob("*.webm")):
            if valid_id(target.stem) and target.stem not in self.removed and target.stat().st_size > 0:
                track = self.tracks.setdefault(target.stem, self.metadata({"id": target.stem}))
                track.update(status="done", ext=target.suffix[1:], bytes=target.stat().st_size, error=None)
        for ident, track in self.tracks.items():
            target = self.audio_path(ident)
            if track["status"] != "done" or not target.is_file():
                track.update(status="queued", bytes=0, total=0, percent=0)

    def audio_path(self, ident):
        ext = "webm" if self.tracks.get(ident, {}).get("ext") == "webm" else "m4a"
        return self.directory / (ident + "." + ext)

    def save(self):
        draft = self.state_path.with_suffix(".tmp")
        draft.write_text(json.dumps(dict(tracks=self.tracks, removed=sorted(self.removed), plan=self.plan,
                                         retired=self.retired, repeatDays=self.repeat_days,
                                         lastRunAt=self.last_run, lastRunStatus=self.run_status)), encoding="utf-8")
        os.replace(draft, self.state_path)

    def extract(self, url, extractor=None, **options):
        from yt_dlp import YoutubeDL
        from yt_dlp.utils import DownloadError, ExtractorError

        with YoutubeDL(dict(quiet=True, logger=Quiet(), skip_download=True,
                            socket_timeout=12, retries=1, extractor_retries=1,
                            js_runtimes={"quickjs": {"path": self.quickjs}}, **options),
                       auto_init=extractor is None) as client:
            try:
                if extractor:
                    from yt_dlp.extractor.youtube import YoutubeMusicSearchURLIE
                    client.add_info_extractor(YoutubeMusicSearchURLIE() if extractor == "YoutubeMusicSearchURL" else youtube_audio_extractor())
                if extractor == "YoutubeMusicSearchURL":
                    # Consume only the requested metadata while the HTTP client is still open.
                    listing = client.extract_info(url, download=False, ie_key=extractor, process=False)
                    return {"entries": list(islice(listing["entries"], options["playlistend"]))}
                return client.extract_info(url, download=False, ie_key=extractor)
            except (DownloadError, ExtractorError) as failure:
                reason = str(failure).lower()
                if re.search(r"403|429|not a bot|po token", reason):
                    raise EngineError("O YouTube recusou esta conexão. Tente outra rede.") from failure
                if re.search(r"requested format|no video formats|signature|challenge|unsupported client", reason):
                    raise FormatUnavailable("Áudio indisponível. Verifique se há uma atualização do Stormusic.") from failure
                raise EngineError("Não foi possível obter dados do YouTube. Verifique a conexão e tente de novo.") from failure

    def resolve(self, ident, refresh=False, local_only=False):
        if not valid_id(ident):
            raise EngineError("ID inválido.", 400)
        with self.lock:
            if ident in self.removed:
                raise EngineError("Faixa removida.", 404)
            track = self.tracks.get(ident, {})
            target = self.audio_path(ident)
            if track.get("status") == "done" and target.is_file():
                return dict(file=str(target), duration=track["duration"], loudnessDb=track.get("loudnessDb"), source="Baixada no Android")
            if local_only:
                raise EngineError("Faixa não baixada.", 404)
            if refresh:
                self.cache.pop(ident, None)
            cached = self.cache.get(ident)
            if cached and cached["expires"] > time.time():
                return cached
            pending = self.resolving.get(ident)
            if pending is None:
                work = self.resolving[ident] = Future()
        if pending is not None:
            return pending.result()
        try:
            if refresh:
                result = self.extract_audio(ident)
            else:
                try:
                    result = self.extract_audio(ident, fast=True)
                except EngineError as failure:
                    # Only skip fallback on explicit rate-limit/refusal; retry full extractor for client/format glitches.
                    if "recusou esta conexão" in str(failure) or "ao vivo" in str(failure):
                        raise
                    result = self.extract_audio(ident)
            with self.lock:
                if ident in self.removed:
                    raise EngineError("Faixa removida.", 404)
                if len(self.cache) >= 100 and ident not in self.cache:
                    self.cache.pop(next(iter(self.cache)))
                self.cache[ident] = result
                work.set_result(result)
            return result
        except BaseException as failure:
            work.set_exception(failure)
            raise
        finally:
            with self.lock:
                del self.resolving[ident]

    def extract_audio(self, ident, fast=False):
        # Media3 can decode progressive AAC and Opus directly, including existing M4A downloads.
        options = {"extractor_args": {"youtube": {"player_client": ["visionos"], "skip": ["dash", "hls"],
                                                  "player_skip": ["initial_data"]}}} if fast else {}
        info = self.extract("https://www.youtube.com/watch?v=" + ident, extractor="Youtube",
                            noplaylist=True, format="bestaudio[protocol=https][ext~='^(m4a|webm)$']/bestaudio[protocol=https]", **options)
        if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
            raise EngineError("Transmissões ao vivo não são suportadas.")
        url = info.get("url", "")
        if not url or not audio_url(url):
            raise FormatUnavailable("A fonte não retornou áudio compatível.")
        expires = parse_qs(urlsplit(url).query).get("expire", [""])[0]
        return dict(url=url, ext="webm" if info.get("ext") == "webm" else "m4a",
                    loudnessDb=source_loudness(info.get("stormusic_loudness_db")), duration=positive_number(info.get("duration")), source="Motor Android",
                    headers=dict(info.get("http_headers", {})), expires=(int(expires) if expires.isdecimal() else time.time() + 600) - 60)

    def search(self, kind, value, limit):
        if kind == "search":
            urls = ["https://music.youtube.com/search?q=" + quote(value) + "#songs", f"ytsearch{limit * 2}:{value}"]
        else:
            urls = [f"https://music.youtube.com/watch?v={value}&list=RDAMVM{value}",
                    f"https://www.youtube.com/watch?v={value}&list=RD{value}"]
        seen = {value} if kind == "related" else set()
        results = []
        last_error = None
        for index, url in enumerate(urls):
            try:
                songs = kind == "search" and index == 0
                if songs:
                    params = dict(extractor="YoutubeMusicSearchURL", extract_flat=True, playlistend=limit)
                    try:
                        data = self.extract(url, extractor_args={"youtubetab": {"skip": ["webpage"]}}, **params)
                    except EngineError:
                        data = self.extract(url, **params)
                else:
                    data = self.extract(url, extract_flat=True, playlistend=limit * 2)
                entries = data.get("entries") or []
                last_error = None
            except EngineError as failure:
                last_error = failure
                continue
            for entry in entries:
                if not entry:
                    continue
                ident = entry.get("id")
                channel = text(entry.get("channel") or entry.get("uploader"))
                availability = entry.get("availability")
                duration = positive_number(entry.get("duration"))
                if (not valid_id(ident) or ident in seen or entry.get("is_live")
                        or entry.get("live_status") in ("is_live", "is_upcoming")
                        or availability in ("private", "premium_only", "subscriber_only", "needs_auth", "unlisted")
                        or (duration and (duration < 45 or duration > 720))):
                    continue
                if index and not (channel.endswith(" - Topic") or "vevo" in channel.lower()):
                    continue
                artist = ", ".join(artist for artist in (entry.get("artists") or []) if isinstance(artist, str))
                results.append(dict(id=ident, title=text(entry.get("title")), artist=text(artist) or re.sub(r" - Topic$|VEVO$", "", channel, flags=re.I).strip(),
                                    album=text(entry.get("album")) or None, duration=duration or None))
                seen.add(ident)
                if len(results) == limit:
                    return results
            if results:
                return results
        if last_error:
            raise last_error
        return results

    @staticmethod
    def metadata(track):
        ident = track["id"]
        return dict(id=ident, title=text(track.get("title")) or ident, artist=text(track.get("artist")),
                    album=text(track.get("album")), duration=positive_number(track.get("duration")), status="queued",
                    bytes=0, total=0, percent=0, attempts=0, error=None, updatedAt=milliseconds())

    def put_plan(self, value):
        raw = value.get("tracks")
        if not isinstance(raw, list) or len(raw) > TRACK_LIMIT:
            raise EngineError("Plano inválido.", 400)
        if any(not isinstance(track, dict) or not valid_id(track.get("id")) for track in raw):
            raise EngineError("ID inválido.", 400)
        with self.lock:
            days = value.get("repeatDays")
            if type(days) is int and 0 <= days <= 10:
                self.repeat_days = days
            now = milliseconds()
            self.retired = {ident: at for ident, at in self.retired.items() if at > now - 10 * DAY * 1000}
            cutoff = now - self.repeat_days * DAY * 1000
            incoming = {track["id"]: self.metadata(track) for track in raw
                        if track["id"] not in self.removed and (self.repeat_days == 0 or self.retired.get(track["id"], 0) <= cutoff)}
            self.plan = list(incoming)
            for ident in list(self.tracks):
                if ident != self.current and ident not in incoming and self.tracks[ident]["status"] != "done":
                    del self.tracks[ident]
            for ident, track in incoming.items():
                if ident not in self.tracks:
                    self.tracks[ident] = track
                else:
                    previous = self.tracks[ident]
                    previous.update(title=track["title"], artist=track["artist"], album=track["album"],
                                    duration=track["duration"] or previous["duration"])
            self.save()
            missing = sum(self.tracks[ident]["status"] != "done" for ident in self.plan)
            if value.get("immediate"):
                self.start(retry_failed=False)
            return dict(accepted=len(self.plan), missing=missing)

    def retire_download(self, ident, at):
        with self.lock:
            if ident not in self.tracks:
                return
            self.audio_path(ident).unlink(missing_ok=True)
            self.tracks.pop(ident)
            self.plan = [item for item in self.plan if item != ident]
            self.retired[ident] = at
            self.save()

    def delete(self, ident):
        with self.lock:
            self.audio_path(ident).unlink(missing_ok=True)
            self.tracks.pop(ident, None)
            self.removed.add(ident)
            self.cache.pop(ident, None)
            self.plan = [item for item in self.plan if item != ident]
            self.save()

    def snapshot(self):
        with self.lock:
            tracks = list(self.tracks.values())
            done = [track for track in tracks if track["status"] == "done"]
            return dict(tracks=[dict(track) for track in tracks], removedIds=sorted(self.removed),
                        summary=dict(done=len(done), total=len(tracks),
                                     failed=sum(track["status"] == "failed" for track in tracks),
                                     bytes=sum(track["bytes"] for track in done),
                                     minutes=sum(track["duration"] for track in done) / 60,
                                     etaSec=None, running=self.running, currentId=self.current,
                                     nextRunAt=0, windowEndAt=0,
                                     lastRunAt=self.last_run, lastRunStatus=self.run_status, pauseUntil=0))

    @staticmethod
    def pending(track, retry_failed):
        return track["status"] != "done" and (retry_failed or track["status"] != "failed"
                                              or track["updatedAt"] <= milliseconds() - RETRY_DELAY)

    def start(self, retry_failed=True):
        with self.lock:
            if self.running or not any(self.pending(self.tracks[ident], retry_failed) for ident in self.plan):
                return
            self.running = True
            Thread(target=self.run_queue, args=(retry_failed,), daemon=True).start()

    def run_queue(self, retry_failed):
        failed = 0
        attempted = set()
        try:
            while True:
                with self.lock:
                    ident = next((ident for ident in self.plan if ident not in attempted
                                  and self.pending(self.tracks[ident], retry_failed)), None)
                    if ident is None:
                        self.finish_run(failed)
                        return
                    attempted.add(ident)
                    track = self.tracks[ident]
                    self.current = ident
                    track.update(status="resolving", bytes=0, percent=0, total=0,
                                 error=None, attempts=track["attempts"] + 1)
                try:
                    self.download(ident, track)
                except Exception as failure:
                    with self.lock:
                        if self.tracks.get(ident) is track:
                            failed += 1
                            error = str(failure) if isinstance(failure, EngineError) else "Download interrompido. Tente de novo."
                            track.update(status="failed", error=error, bytes=0, updatedAt=milliseconds())
        except BaseException:
            with self.lock:
                self.finish_run(failed)
            raise

    def finish_run(self, failed):
        self.running = False
        self.current = None
        self.last_run = milliseconds()
        self.run_status = f"{failed} download(s) com falha." if failed else "Downloads atualizados."
        self.save()

    def download(self, ident, track=None):
        if track is None:
            with self.lock:
                track = self.tracks[ident]
        source = self.resolve(ident, refresh=track.get("attempts", 0) > 1)
        partial = self.directory / (ident + ".part")
        count = 0
        try:
            with open_audio(source) as response:
                media_type = "audio/webm" if source["ext"] == "webm" else "audio/mp4"
                length = int(response.headers.get("Content-Length", "0"))
                if (response.status != 200 or not audio_url(response.url) or
                        response.headers.get_content_type() not in (media_type, "application/octet-stream") or
                        not 0 < length <= FILE_LIMIT):
                    raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                with partial.open("wb") as output:
                    while chunk := response.read(65536):
                        count += len(chunk)
                        if count > length:
                            raise EngineError("Tamanho do áudio inválido.")
                        with self.lock:
                            if self.tracks.get(ident) is not track:
                                return
                            track.update(status="downloading", bytes=count, total=length, percent=count * 100 // length)
                        output.write(chunk)
                    if count != length:
                        raise EngineError("Download incompleto.")
                    output.flush()
                    os.fsync(output.fileno())
            with self.lock:
                if self.tracks.get(ident) is not track:
                    return
                done = sorted((item for item in self.tracks.values() if item["status"] == "done"),
                              key=lambda item: item["updatedAt"])
                used = sum(item["bytes"] for item in done)
                obsolete = [item for item in done if item["id"] not in self.plan]
                while len(done) >= TRACK_LIMIT or used + count > TOTAL_LIMIT:
                    if not obsolete:
                        raise EngineError("Limite de armazenamento de áudio atingido.")
                    victim = obsolete.pop(0)
                    self.audio_path(victim["id"]).unlink(missing_ok=True)
                    done.remove(victim)
                    used -= victim["bytes"]
                    del self.tracks[victim["id"]]
                os.replace(partial, self.directory / (ident + "." + source["ext"]))
                track.update(status="done", ext=source["ext"], loudnessDb=source["loudnessDb"], bytes=count, total=count, percent=100, updatedAt=milliseconds(),
                             duration=source["duration"] or track["duration"])
                self.save()
        finally:
            partial.unlink(missing_ok=True)

    def request(self, path, method, body):
        if path == "/health" and method == "GET":
            from yt_dlp.version import __version__
            return 200, dict(status="ok", js_runtime="QuickJS", ytdlp_version=__version__)
        if path == "/api/v1/library" and method == "GET":
            return 200, self.snapshot()
        if path == "/api/v1/plan" and method == "PUT":
            value = json.loads(body)
            if not isinstance(value, dict):
                raise EngineError("Plano inválido.", 400)
            return 200, self.put_plan(value)
        if path == "/api/v1/library/run" and method == "POST":
            self.start()
            return 202, None
        url = urlsplit(path)
        if method == "DELETE" and url.path.startswith("/api/v1/library/"):
            ident = url.path.removeprefix("/api/v1/library/")
            if not valid_id(ident):
                raise EngineError("ID inválido.", 400)
            self.delete(ident)
            return 204, None
        if method == "GET" and url.path.startswith("/api/resolve/"):
            source = self.resolve(url.path.removeprefix("/api/resolve/"))
            return 200, {key: source[key] for key in ("source", "duration")}
        if method == "GET" and url.path in ("/api/v1/audio/search", "/api/v1/audio/related"):
            kind = url.path.rsplit("/", 1)[-1]
            query = parse_qs(url.query)
            value = query.get("q" if kind == "search" else "id", [""])[0].strip()
            limit = query.get("limit", ["25"])[0]
            if (not re.fullmatch(r"[0-9]{1,2}", limit) or not 1 <= int(limit) <= 50 or
                    not (0 < len(value) <= 200 if kind == "search" else valid_id(value))):
                raise EngineError("Busca, ID ou limite inválido.", 400)
            return 200, dict(results=self.search(kind, value, int(limit)))
        raise EngineError("Operação indisponível no aplicativo Android.", 404)

    def request_json(self, path, method, body):
        try:
            status, result = self.request(path, method, body)
        except EngineError as error:
            status, result = error.status, dict(error=dict(message=str(error)))
        except ValueError:
            status, result = 400, dict(error=dict(message="Pedido inválido."))
        except Exception:
            status, result = 500, dict(error=dict(message="O motor Android não conseguiu concluir a operação."))
        return json.dumps(dict(status=status, body=result))

    def resolve_json(self, ident, refresh=False, local_only=False):
        return json.dumps(self.resolve(ident, refresh, local_only))

    def completed_downloads_json(self):
        with self.lock:
            return json.dumps([track for ident, track in self.tracks.items()
                               if track["status"] == "done" and ident not in self.removed
                               and self.audio_path(ident).is_file()])
