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
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import HTTPSHandler, HTTPRedirectHandler, Request, build_opener


VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
FILE_LIMIT = 64 * 1024**2
TOTAL_LIMIT = 512 * 1024**2
TRACK_LIMIT = 40
DAY = 86400
RETRY_DELAY = 5 * 60 * 1000
UNPLAYABLE_TTL_MS = 7 * DAY * 1000
UNPLAYABLE_LIMIT = 500
AUDIO_CONTENT_TYPES = (
    "audio/mp4",
    "audio/x-m4a",
    "audio/webm",
    "audio/ogg",
    "application/octet-stream",
)
UNWANTED_INSTRUMENTAL_RE = re.compile(
    r"(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|"
    r"sem (?:voz|vocal)|minus one|beat only|instrumental version|versao instrumental|"
    r"instrumental cover|karaoke version)(?:$|[^a-z])"
)
DEAD_TITLE_RE = re.compile(r"^\[(deleted|private) video\]$", re.I)


class EngineError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


class FormatUnavailable(EngineError):
    pass


class TrackUnavailable(EngineError):
    def __init__(self, message="Faixa indisponível."):
        super().__init__(message, status=404)


class ClientBlocked(EngineError):
    def __init__(self, message="O YouTube recusou esta conexão. Tente outra rede."):
        super().__init__(message, status=502)


class NetworkError(EngineError):
    def __init__(self, message="Não foi possível conectar ao YouTube. Verifique a conexão."):
        super().__init__(message, status=503)


def is_unwanted_instrumental(title, artist=""):
    import unicodedata
    combined = f"{title} {artist}"
    normalized = "".join(
        ch for ch in unicodedata.normalize("NFD", combined)
        if unicodedata.category(ch) != "Mn"
    ).lower()
    return bool(UNWANTED_INSTRUMENTAL_RE.search(normalized))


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
        self.unplayable = {}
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
            now = milliseconds()
            raw_unplayable = state.get("unplayableV2") or {}
            if isinstance(raw_unplayable, dict):
                self.unplayable = {
                    ident: at for ident, at in raw_unplayable.items()
                    if valid_id(ident) and isinstance(at, (int, float)) and now - at < UNPLAYABLE_TTL_MS
                }
            self.repeat_days = state.get("repeatDays", 1)
            self.plan = state["plan"]
            self.last_run = state["lastRunAt"]
            self.run_status = state["lastRunStatus"]
        for partial in self.directory.glob("*.part"):
            partial.unlink()
        for target in chain(self.directory.glob("*.m4a"), self.directory.glob("*.webm")):
            if valid_id(target.stem) and target.stem not in self.removed and not self.is_unplayable(target.stem) and target.stat().st_size > 0:
                track = self.tracks.setdefault(target.stem, self.metadata({"id": target.stem}))
                track.update(status="done", ext=target.suffix[1:], bytes=target.stat().st_size, error=None)
        for ident, track in list(self.tracks.items()):
            if self.is_unplayable(ident):
                self.audio_path(ident).unlink(missing_ok=True)
                del self.tracks[ident]
                continue
            target = self.audio_path(ident)
            if track["status"] != "done" or not target.is_file() or target.stat().st_size == 0:
                track.update(status="queued", bytes=0, total=0, percent=0)

    def _prune_unplayable(self, now=None):
        now = milliseconds() if now is None else now
        expired = [ident for ident, at in self.unplayable.items() if now - at >= UNPLAYABLE_TTL_MS]
        for ident in expired:
            del self.unplayable[ident]

    def is_unplayable(self, ident):
        if not valid_id(ident):
            return True
        with self.lock:
            at = self.unplayable.get(ident)
            if at is None:
                return False
            if milliseconds() - at >= UNPLAYABLE_TTL_MS:
                del self.unplayable[ident]
                return False
            return True

    def mark_unplayable(self, ident):
        if not valid_id(ident):
            return
        with self.lock:
            now = milliseconds()
            self._prune_unplayable(now)
            self.unplayable[ident] = now
            if len(self.unplayable) > UNPLAYABLE_LIMIT:
                ordered = sorted(self.unplayable.items(), key=lambda pair: pair[1], reverse=True)[:UNPLAYABLE_LIMIT]
                self.unplayable = dict(ordered)
            self.cache.pop(ident, None)
            if ident in self.tracks:
                self.audio_path(ident).unlink(missing_ok=True)
                self.tracks.pop(ident, None)
            if ident in self.plan:
                self.plan = [item for item in self.plan if item != ident]
            self.save()

    def unplayable_ids(self):
        with self.lock:
            self._prune_unplayable()
            return sorted(self.unplayable.keys())

    def unplayable_ids_json(self):
        return json.dumps(self.unplayable_ids())

    def audio_path(self, ident):
        ext = "webm" if self.tracks.get(ident, {}).get("ext") == "webm" else "m4a"
        return self.directory / (ident + "." + ext)

    def save(self):
        draft = self.state_path.with_suffix(".tmp")
        draft.write_text(json.dumps(dict(tracks=self.tracks, removed=sorted(self.removed), plan=self.plan,
                                         retired=self.retired, unplayableV2=self.unplayable, repeatDays=self.repeat_days,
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
                if re.search(r"timed out|name or service not known|temporary failure in name resolution|network is unreachable|connection reset|connection refused|failed to establish a new connection|urlopen error|nodename nor servname|getaddrinfo", reason):
                    raise NetworkError("Não foi possível conectar ao YouTube. Verifique a conexão.") from failure
                if re.search(r"video unavailable|private video|this video is not available|removed by the uploader|account associated with this video has been terminated|copyright|members-only|join this channel|requires payment|not available in your country|blocked it in your country|video has been removed|premieres in|live event will begin|live stream recording is not available", reason):
                    raise TrackUnavailable("Faixa indisponível.") from failure
                if re.search(r"sign in to confirm your age|age-restricted", reason):
                    raise FormatUnavailable("Faixa com restrição de idade neste cliente.") from failure
                if re.search(r"403|429|not a bot|po token", reason):
                    raise ClientBlocked("O YouTube recusou esta conexão. Tente outra rede.") from failure
                if re.search(r"requested format|no video formats|signature|challenge|unsupported client|sabr|nsig", reason):
                    raise FormatUnavailable("Áudio indisponível. Verifique se há uma atualização do Stormusic.") from failure
                raise EngineError("Não foi possível obter dados do YouTube. Verifique a conexão e tente de novo.") from failure

    def resolve(self, ident, refresh=False, local_only=False):
        if not valid_id(ident):
            raise EngineError("ID inválido.", 400)
        with self.lock:
            if ident in self.removed:
                raise EngineError("Faixa removida.", 404)
            if self.is_unplayable(ident):
                raise TrackUnavailable("Faixa indisponível.")
            track = self.tracks.get(ident, {})
            target = self.audio_path(ident)
            if track.get("status") == "done" and target.is_file() and target.stat().st_size > 0:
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
            strategies = (
                [(False, None), (False, "android_vr"), (False, "tv")]
                if refresh
                else [(True, None), (False, None), (False, "android_vr"), (False, "tv")]
            )
            result = None
            last_error = None
            format_failures = 0
            for fast, client in strategies:
                try:
                    result = self.extract_audio(ident, fast=fast, client=client)
                    break
                except TrackUnavailable:
                    self.mark_unplayable(ident)
                    raise
                except NetworkError:
                    raise
                except FormatUnavailable as failure:
                    format_failures += 1
                    last_error = failure
                except EngineError as failure:
                    last_error = failure
            if result is None:
                if format_failures == len(strategies):
                    self.mark_unplayable(ident)
                    raise TrackUnavailable("Faixa indisponível.") from last_error
                raise last_error or EngineError("Não foi possível resolver esta faixa.")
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

    def extract_audio(self, ident, fast=False, client=None):
        # Media3 can decode progressive AAC and Opus directly, including existing M4A downloads.
        if client == "android_vr":
            options = {"extractor_args": {"youtube": {"player_client": ["android_vr"], "skip": ["dash", "hls"]}}}
        elif client == "tv":
            options = {"extractor_args": {"youtube": {"player_client": ["tv"], "skip": ["dash", "hls"]}}}
        elif fast:
            options = {"extractor_args": {"youtube": {"player_client": ["visionos"], "skip": ["dash", "hls"],
                                                      "player_skip": ["initial_data"]}}}
        else:
            options = {}
        info = self.extract("https://www.youtube.com/watch?v=" + ident, extractor="Youtube",
                            noplaylist=True, format="bestaudio[protocol=https][ext~='^(m4a|webm)$']/bestaudio[protocol=https]/bestaudio[vcodec=none][protocol^=http]", **options)
        if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
            raise TrackUnavailable("Transmissões ao vivo não são suportadas.")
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
                title = text(entry.get("title")).strip()
                channel = text(entry.get("channel") or entry.get("uploader"))
                availability = entry.get("availability")
                duration = positive_number(entry.get("duration"))
                if (not valid_id(ident) or ident in seen or ident in self.removed or self.is_unplayable(ident)
                        or not title or DEAD_TITLE_RE.match(title)
                        or entry.get("is_live")
                        or entry.get("live_status") in ("is_live", "is_upcoming")
                        or availability in ("private", "premium_only", "subscriber_only", "needs_auth", "unlisted")
                        or (duration and (duration < 45 or duration > 720))
                        or is_unwanted_instrumental(title, channel)):
                    continue
                if index and not (channel.endswith(" - Topic") or "vevo" in channel.lower()):
                    continue
                artist = ", ".join(artist for artist in (entry.get("artists") or []) if isinstance(artist, str))
                results.append(dict(id=ident, title=title, artist=text(artist) or re.sub(r" - Topic$|VEVO$", "", channel, flags=re.I).strip(),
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
            self._prune_unplayable(now)
            self.retired = {ident: at for ident, at in self.retired.items() if at > now - 10 * DAY * 1000}
            cutoff = now - self.repeat_days * DAY * 1000
            incoming = {track["id"]: self.metadata(track) for track in raw
                        if track["id"] not in self.removed
                        and not self.is_unplayable(track["id"])
                        and (self.repeat_days == 0 or self.retired.get(track["id"], 0) <= cutoff)}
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
            self._prune_unplayable()
            tracks = [track for track in self.tracks.values() if not self.is_unplayable(track["id"])]
            done = [track for track in tracks if track["status"] == "done"]
            return dict(tracks=[dict(track) for track in tracks], removedIds=sorted(self.removed),
                        unplayableIds=sorted(self.unplayable.keys()),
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
                except TrackUnavailable:
                    # Permanently unavailable tracks are quarantined and purged silently so the user never sees failed items.
                    self.mark_unplayable(ident)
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
        partial = self.directory / (ident + ".part")
        for attempt in range(2):
            source = self.resolve(ident, refresh=(attempt > 0 or track.get("attempts", 0) > 1))
            count = 0
            try:
                with open_audio(source) as response:
                    length = int(response.headers.get("Content-Length", "0"))
                    if (response.status != 200 or not audio_url(response.url) or
                            response.headers.get_content_type() not in AUDIO_CONTENT_TYPES or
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
                return
            except HTTPError as failure:
                partial.unlink(missing_ok=True)
                if attempt == 0 and failure.code in (403, 410):
                    with self.lock:
                        self.cache.pop(ident, None)
                    continue
                raise EngineError("A fonte recusou o download temporariamente.") from failure
            except URLError as failure:
                partial.unlink(missing_ok=True)
                raise NetworkError("Conexão interrompida durante o download.") from failure
            finally:
                partial.unlink(missing_ok=True)

    def prefetch(self, ids):
        failed = []
        for ident in ids[:6]:
            if not valid_id(ident):
                continue
            with self.lock:
                if ident in self.removed:
                    continue
                if self.is_unplayable(ident):
                    failed.append(ident)
                    continue
                track = self.tracks.get(ident, {})
                if track.get("status") == "done" and self.audio_path(ident).is_file():
                    continue
                cached = self.cache.get(ident)
                if cached and cached["expires"] > time.time():
                    continue
            try:
                self.resolve(ident)
            except TrackUnavailable:
                failed.append(ident)
            except NetworkError:
                break
            except Exception:
                pass
        return failed

    def prefetch_ids_json(self, ids_json):
        ids = json.loads(ids_json)
        if not isinstance(ids, list):
            return "[]"
        return json.dumps(self.prefetch([item for item in ids if isinstance(item, str)]))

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
        if path == "/api/v1/prefetch" and method == "POST":
            value = json.loads(body)
            ids = value.get("ids") if isinstance(value, dict) else None
            if not isinstance(ids, list) or not 1 <= len(ids) <= 5 or any(not valid_id(item) for item in ids):
                raise EngineError("Envie de 1 a 5 IDs válidos.", 400)
            failed = self.prefetch(ids)
            return 200, dict(unplayableIds=failed)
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
                               and not self.is_unplayable(ident)
                               and self.audio_path(ident).is_file()
                               and self.audio_path(ident).stat().st_size > 0])
