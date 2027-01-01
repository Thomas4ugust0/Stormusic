import http.client
import json
import math
import os
from pathlib import Path
from itertools import chain, islice
import random
import re
import ssl
from concurrent.futures import Future, ThreadPoolExecutor
from threading import Condition, RLock, Thread, Timer, local as thread_local
import time
import unicodedata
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
DOWNLOAD_CONCURRENCY = 2
DOWNLOAD_CHUNK_SIZE = 131072
CONTENT_RANGE_RE = re.compile(r"^bytes (\d+)-(\d+)/(\d+)$")
AUDIO_CONTENT_TYPES = (
    "audio/mp4",
    "audio/x-m4a",
    "audio/webm",
    "audio/ogg",
    "audio/mpeg",
    "audio/aac",
    "audio/opus",
    "application/octet-stream",
)
UNWANTED_INSTRUMENTAL_RE = re.compile(
    r"(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|"
    r"sem (?:voz|vocal)|minus one|beat only|instrumental version|versao instrumental|"
    r"instrumental cover|karaoke version)(?:$|[^a-z])"
)
DERIVATIVE_EDIT_EXPLICIT_RE = re.compile(
    r"(?:^|[^a-z0-9])(slowed\s*(?:\+|&|and|e|/|\s)\s*(?:reverb|pitched)|"
    r"reverb\s*(?:\+|&|and|e|/)\s*slowed|sped\s*up|speed\s*up\s*(?:version|edit|remix)?|"
    r"nightcore|8d\s*(?:audio|music|version|mix)?|bass\s*boosted|bassboosted|"
    r"pitched\s*(?:down|up)|tiktok\s*(?:version|edit|remix)|"
    r"1\s*hour\s*(?:loop|version)|10\s*hours?|pot[- ]?pourri|pout[- ]?pourri)(?:$|[^a-z0-9])"
)
QUALIFIER_DERIVATIVE_EDIT_RE = re.compile(
    r"(?:^|[^a-z0-9])(slowed|reverb|sped\s*up|nightcore|8d|pitched\s*(?:down|up)|"
    r"chipmunk|mashup|megamix|medley|pot[- ]?pourri|looped|bass\s*boosted|tiktok)(?:$|[^a-z0-9])"
)
AUDIENCE_EXPLICIT_RE = re.compile(
    r"(?:^|[^a-z0-9])(ao vivo|gravad[oa] ao vivo|gravacao ao vivo|gravacao do dvd|do dvd|no dvd|"
    r"dvd oficial|dvd completo|clipe do dvd|video oficial do dvd|faixa do dvd|parte do dvd|"
    r"com plateia|com publico|plateia cantando|publico cantando|galera cantando|multidao cantando|"
    r"torcida cantando|palmas da plateia|no show|em show|show ao vivo|show completo|pocket show|"
    r"acustico mtv|mtv ao vivo|luau mtv|mtv unplugged|unplugged|ministracao|espontaneo|pregacao|"
    r"sermao|testemunho|culto ao vivo|conferencia ao vivo|oracao ao vivo|palavra ao vivo|louvor ao vivo|"
    r"live at|live from|live in|live on|live @|live performance|live version|live concert|"
    r"live recording|live session|live acoustic|live set|live show|live tour|live video|live audio|"
    r"official live|live medley|live jam|live rip|live broadcast|live studio audience|in concert|"
    r"concert version|concert film|concert recording|full concert|full show|full set|tiny desk|"
    r"live lounge|vevo live|audiotree live|live on kexp|jools holland|later with jools|"
    r"saturday night live|snl performance|jimmy fallon|jimmy kimmel|stephen colbert|graham norton|"
    r"james corden|halftime show|crowd singing|audience singing|with crowd|with audience|crowd noise|"
    r"crowd reaction|sing[- ]?along|fancam|fan cam|bootleg|soundboard|en vivo|en directo|"
    r"grabado en vivo|sesion en vivo|desde el estadio|desde el auditorio|podcast|entrevista|"
    r"interview|reagindo|reaction to|reacting to|reacao a|comentando|falando sobre|bastidores|"
    r"behind the scenes|making of|soundcheck|passagem de som|rehearsal|ensaio|radio rip|dj talk|"
    r"intro talk|audiobook)(?:$|[^a-z0-9])"
)
QUALIFIER_AUDIENCE_RE = re.compile(
    r"(?:^|[^a-z0-9])(live|dvd|show|concert|concierto|plateia|publico|aplausos|applause|palmas|"
    r"clapping|cheering|crowd|audience|encore|fancam|bootleg|acustico (?:em|no|na|do|da|barzinho|buteco|boteco)|"
    r"barzinho|buteco|boteco|churrasquinho|tardezinha|rock in rio|lollapalooza|glastonbury|coachella|"
    r"woodstock|wembley|madison square garden|royal albert hall|red rocks|budokan|maracana|allianz parque|"
    r"villa mix|festeja|garota vip|barretos|credicard hall|citibank hall|tom brasil|vivo rio|"
    r"espaco das americas|espaco unimed|canecao|movistar arena|auditorio nacional|luna park|vina del mar|"
    r"reading festival|bonnaroo|tomorrowland|ultra music festival|festival|estadio|stadium|arena|tour|"
    r"turne|snl|kexp|bbc radio 1|npr music|react|reaction|reacao|speech|discurso|palestra|cortes|"
    r"snippet|trecho|teaser|trailer|recorded at|filmed at|gravado em|gravado no|gravado na|"
    r"phone recording|fan video)(?:$|[^a-z0-9])"
)
ALBUM_AUDIENCE_RE = re.compile(
    r"(?:^|[^a-z0-9])(ao vivo|en vivo|en directo|dvd|unplugged|acustico mtv|in concert|concierto|"
    r"buteco|boteco|churrasquinho|tardezinha|plateia|publico|aplausos|crowd|audience|tour|turne|"
    r"festival|estadio|stadium|arena|rock in rio|lollapalooza|glastonbury|coachella|wembley|"
    r"madison square garden|royal albert hall|maracana|allianz parque|villa mix|festeja|garota vip|"
    r"barretos|tiny desk|live lounge|kexp|bootleg|soundboard|podcast|entrevista)(?:$|[^a-z0-9])"
)
ALBUM_LIVE_RE = re.compile(
    r"(?:^|[\s(\[-])live(?:\s*(?:at|from|in|on|@|\d{2,4}|album|version|session|concert|recording|"
    r"performance|ep|lp|set|show|tour|acoustic)|[\s)\]]*$)"
)
CHANNEL_AUDIENCE_RE = re.compile(
    r"(?:^|[^a-z0-9])(npr music|tiny desk|kexp|bbc radio 1|audiotree|jam in the van|the tonight show|"
    r"jimmy fallon|jimmy kimmel|late show|stephen colbert|saturday night live|mtv unplugged|vevo live|"
    r"rock in rio|lollapalooza|podcast|podpah|flow podcast|cortes d[eao])(?:$|[^a-z0-9])"
)
DESCRIPTION_LIVE_RE = re.compile(
    r"(?:^|[^a-z0-9])(gravad[oa] ao vivo|gravacao ao vivo|gravad[oa] no show|gravad[oa] em show|"
    r"gravacao do dvd|extraid[oa] do dvd|parte do dvd|faixa do dvd|video oficial do dvd|"
    r"clipe oficial do dvd|show gravado|dvd gravado|com participacao da plateia|"
    r"recorded live (?:at|in|from|on)|filmed live (?:at|in|from|on)|captured live (?:at|in|from|on)|"
    r"performed live (?:at|in|from|on)|live performance from|live recording (?:from|at)|"
    r"grabado en vivo|from the live album|from the dvd|do album ao vivo)(?:$|[^a-z0-9])"
)
LIVE_TAGS = {
    "ao vivo", "dvd ao vivo", "show ao vivo", "gravacao ao vivo", "live performance",
    "live concert", "live version", "live session", "live recording", "en vivo", "en directo",
    "mtv unplugged", "acustico mtv", "tiny desk", "tiny desk concert", "fancam", "fan cam",
    "bootleg", "plateia", "com plateia", "crowd singing", "audience singing", "pocket show",
}
CHAPTER_AUDIENCE_RE = re.compile(
    r"(?:^|[^a-z0-9])(aplausos|applause|plateia|crowd|cheering|fala|discurso|speech|talking|"
    r"interview|entrevista|ministracao|oracao|palestra|encore|banter|audience)(?:$|[^a-z0-9])"
)
BRACKETED_QUALIFIER_RE = re.compile(r"\(([^)]+)\)|\[([^\]]+)\]|\{([^}]+)\}")
TRAILING_QUALIFIER_RE = re.compile(r"\s(?:[-–—|/:])\s(.+)$")
TRAILING_SONG_NOISE_RE = re.compile(
    r"\b(remaster(ed)?|(?:19|20)\d{2}|official|oficial|audio|video|clipe|visualizer|lyric(s)?|letra|"
    r"legendado|edit|radio|extended|version|versao|remix|mix|acoustic|acustico|live|ao vivo|single|"
    r"explicit|clean|deluxe|bonus|mono|stereo|demo|sped up|slowed|reverb|nightcore|8d|hd|4k|feat|ft|"
    r"from|original|soundtrack|theme)\b"
)
SONG_NOISE_WORDS_RE = re.compile(
    r"\b(feat|ft|featuring|with|remaster(ed)?|\d{4}\s+remaster|live|ao vivo|acoustic|acustico|remix|"
    r"mix|edit|radio edit|extended|version|versao|cover|karaoke|instrumental|lyrics?|letra|legendado|"
    r"official|oficial|video|clipe|audio|visualizer|hd|4k|sped up|slowed|reverb|nightcore|8d|mono|"
    r"stereo|demo|deluxe|bonus track|single|explicit|clean)\b"
)
GENERIC_ARTISTS = {"various artists", "unknown", "desconhecido", "artista", "topic", "music"}
DEAD_TITLE_RE = re.compile(r"^\[(deleted|private) video\]$", re.I)

RESOLVE_BUDGET_PLAY_SEC = 10.0
RESOLVE_BUDGET_DOWNLOAD_SEC = 14.0
RESOLVE_BUDGET_PREFETCH_SEC = 5.0
AUDIO_FORMAT_SELECTOR = (
    "bestaudio[protocol=https][acodec^=opus][format_id!*=drc][format_note!*=DRC]/"
    "bestaudio[protocol=https][ext=webm][format_id!*=drc][format_note!*=DRC]/"
    "bestaudio[protocol=https][ext=m4a][format_id!*=drc][format_note!*=DRC]/"
    "bestaudio[protocol=https][ext~='^(webm|m4a)$']/"
    "bestaudio[protocol=https]/"
    "bestaudio[vcodec=none][protocol^=http]"
)


def audio_codec_label(acodec, ext=""):
    raw = str(acodec or "").lower()
    if "opus" in raw:
        return "Opus"
    if "mp4a" in raw or "aac" in raw:
        return "AAC"
    if "vorbis" in raw:
        return "Vorbis"
    if "flac" in raw:
        return "FLAC"
    if str(ext or "").lower() == "webm":
        return "Opus"
    return "AAC"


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
    def __init__(self, message="O YouTube limitou temporariamente esta rede. Troque entre Wi-Fi e dados móveis ou aguarde alguns minutos."):
        super().__init__(message, status=502)


class NetworkError(EngineError):
    def __init__(self, message="Não foi possível conectar ao YouTube. Verifique a conexão."):
        super().__init__(message, status=503)


def _is_rate_limit_http(error):
    return isinstance(error, HTTPError) and error.code in (403, 429)


def normalize_text(value):
    if not isinstance(value, str) or not value:
        return ""
    return "".join(
        ch for ch in unicodedata.normalize("NFD", value)
        if unicodedata.category(ch) != "Mn"
    ).lower()


def is_unwanted_instrumental(title, artist=""):
    return bool(UNWANTED_INSTRUMENTAL_RE.search(normalize_text(f"{title} {artist}")))


def is_likely_derivative_edit(title=""):
    norm_title = normalize_text(title)
    if not norm_title:
        return False
    if DERIVATIVE_EDIT_EXPLICIT_RE.search(norm_title):
        return True
    for match in BRACKETED_QUALIFIER_RE.finditer(norm_title):
        qualifier = match.group(1) or match.group(2) or match.group(3) or ""
        if qualifier and QUALIFIER_DERIVATIVE_EDIT_RE.search(qualifier):
            return True
    without_brackets = BRACKETED_QUALIFIER_RE.sub(" ", norm_title)
    trailing = TRAILING_QUALIFIER_RE.search(without_brackets)
    if trailing and QUALIFIER_DERIVATIVE_EDIT_RE.search(trailing.group(1)):
        return True
    return False


def is_likely_live_or_audience(title="", artist="", album=""):
    norm_title = normalize_text(title)
    norm_artist = normalize_text(artist)
    norm_album = normalize_text(album)
    if norm_title and AUDIENCE_EXPLICIT_RE.search(norm_title):
        return True
    if norm_artist and CHANNEL_AUDIENCE_RE.search(norm_artist):
        return True
    if norm_album and (
        AUDIENCE_EXPLICIT_RE.search(norm_album)
        or ALBUM_AUDIENCE_RE.search(norm_album)
        or ALBUM_LIVE_RE.search(norm_album)
    ):
        return True
    if norm_title:
        for match in BRACKETED_QUALIFIER_RE.finditer(norm_title):
            qualifier = match.group(1) or match.group(2) or match.group(3) or ""
            if qualifier and QUALIFIER_AUDIENCE_RE.search(qualifier):
                return True
        without_brackets = BRACKETED_QUALIFIER_RE.sub(" ", norm_title)
        trailing = TRAILING_QUALIFIER_RE.search(without_brackets)
        if trailing and QUALIFIER_AUDIENCE_RE.search(trailing.group(1)):
            return True
    return False


def is_audience_info(info):
    if not isinstance(info, dict):
        return False
    if info.get("is_live") or info.get("was_live") or info.get("live_status") in ("is_live", "is_upcoming", "was_live", "post_live"):
        return True
    title = info.get("title") or ""
    channel = info.get("channel") or info.get("uploader") or ""
    album = info.get("album") or ""
    if is_likely_live_or_audience(title, channel, album):
        return True
    description = info.get("description")
    if isinstance(description, str) and description:
        if description.startswith("Provided to YouTube by "):
            blocks = [part.strip() for part in re.split(r"\r?\n\s*\r?\n", description) if part.strip()]
            if len(blocks) >= 3 and not re.match(r"^(?:℗|©|released on:|auto-generated)", blocks[2], re.I):
                if is_likely_live_or_audience("", "", blocks[2]):
                    return True
        if DESCRIPTION_LIVE_RE.search(normalize_text(description[:1800])):
            return True
    tags = info.get("tags")
    if isinstance(tags, list):
        for raw_tag in tags:
            if isinstance(raw_tag, str) and normalize_text(raw_tag).strip() in LIVE_TAGS:
                return True
    chapters = info.get("chapters")
    if isinstance(chapters, list):
        for chapter in chapters:
            chapter_title = chapter.get("title") if isinstance(chapter, dict) else ""
            if isinstance(chapter_title, str) and chapter_title and CHAPTER_AUDIENCE_RE.search(normalize_text(chapter_title)):
                return True
    return False


def compact_artist_key(artist):
    cleaned = clean_channel_artist(artist)
    norm = normalize_text(cleaned)
    if not norm or norm in GENERIC_ARTISTS:
        return ""
    primary = re.split(r",|&| x | e | feat\.?| ft\.?", norm)[0]
    compact = re.sub(r"[^a-z0-9]+", "", primary)
    return "" if compact in ("variousartists", "unknown", "desconhecido", "artista", "topic", "music") else compact


def song_dedup_key(title, artist=""):
    norm_title = normalize_text(title)
    if not norm_title:
        return ""
    compact_artist = compact_artist_key(artist)
    stripped = BRACKETED_QUALIFIER_RE.sub(" ", norm_title).strip()
    sep = ARTIST_SEPARATOR_RE.match(stripped)
    if sep:
        left_compact = compact_artist_key(sep.group(1))
        right = sep.group(2).strip()
        if compact_artist and left_compact and (
            left_compact == compact_artist
            or (len(left_compact) >= 4 and (left_compact in compact_artist or compact_artist in left_compact))
        ):
            stripped = right
        elif TRAILING_SONG_NOISE_RE.search(right):
            stripped = sep.group(1).strip()
    trailing = TRAILING_QUALIFIER_RE.search(stripped)
    if trailing and TRAILING_SONG_NOISE_RE.search(trailing.group(1)):
        stripped = stripped[:trailing.start()].strip()
    stripped = re.sub(r"\b(?:feat|ft)\.?\s.*$", " ", stripped)
    stripped = SONG_NOISE_WORDS_RE.sub(" ", stripped)
    base_title = re.sub(r"[^a-z0-9]+", " ", stripped).strip()
    if not base_title:
        return ""
    return f"{compact_artist}::{base_title}" if compact_artist else f"::{base_title}"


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


SPOTIFY_PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9]{16,32}$")
SPOTIFY_URL_PLAYLIST_RE = re.compile(r"/(?:intl-[a-z-]+/)?(?:embed/)?playlist/([A-Za-z0-9]{16,32})", re.I)
SPOTIFY_NEXT_DATA_RE = re.compile(r'<script\s+id="__NEXT_DATA__"\s+type="application/json">(.*?)</script>', re.I | re.S)
YTM_INNERTUBE_BASE = "https://music.youtube.com/youtubei/v1/"
YTM_INNERTUBE_URL = YTM_INNERTUBE_BASE + "search?prettyPrint=false"
YTM_SONGS_PARAMS = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D"
YTM_ARTISTS_PARAMS = "EgWKAQIgAWoKEAkQBRAKEAMQBA%3D%3D"
DURATION_RE = re.compile(r"^(?:(\d+):)?(\d{1,2}):(\d{2})$")
YEAR_RE = re.compile(r"^(?:19|20)\d{2}$")
ARTIST_SEPARATOR_RE = re.compile(r"^(.{2,60}?)\s+(?:-|–|—)\s+(.{2,})$")
CHANNEL_SUFFIX_RE = re.compile(r"\s*(?:-?\s*Topic|VEVO|Official(?:\s+Channel)?|Oficial)\s*$", re.I)
CHANNEL_PREFIX_RE = re.compile(r"^Official\s+", re.I)
GENERIC_RADIO_CHIPS = {
    "tudo", "all", "em alta", "popular", "descobrir", "discover",
    "musicas pouco conhecidas", "deep cuts", "familiar", "conhecidas",
    "para voce", "for you",
}
MOOD_RADIO_CHIPS = {
    "agitada", "relaxante", "foco", "festa", "romance", "para treinar", "treino",
    "melancolia", "triste", "feliz", "energia", "energize", "workout", "chill",
    "focus", "party", "sad", "happy", "feel good", "commute", "sleep", "instrumental",
}
DECADE_CHIP_RE = re.compile(r"^(?:anos\s+\d{4}|(?:19|20)\d0s?)$")


def parse_duration_text(raw):
    if not isinstance(raw, str):
        return None
    m = DURATION_RE.match(raw.strip())
    if not m:
        return None
    hours = int(m.group(1) or 0)
    minutes = int(m.group(2))
    seconds = int(m.group(3))
    total = hours * 3600 + minutes * 60 + seconds
    return total if total > 0 else None


def clean_channel_artist(channel):
    value = text(channel).strip()
    if not value:
        return ""
    value = CHANNEL_SUFFIX_RE.sub("", value).strip()
    value = CHANNEL_PREFIX_RE.sub("", value).strip()
    return value


def extract_artist_and_title(raw_title, raw_artists=None, raw_channel=""):
    title = text(raw_title).strip()
    artist = ""
    if isinstance(raw_artists, list):
        names = [a.strip() for a in raw_artists if isinstance(a, str) and a.strip()]
        artist = ", ".join(names)
    elif isinstance(raw_artists, str):
        artist = raw_artists.strip()
    if not artist:
        artist = clean_channel_artist(raw_channel)
    sep = ARTIST_SEPARATOR_RE.match(title)
    if not artist or normalize_text(artist) in GENERIC_ARTISTS:
        if sep:
            cand_artist = sep.group(1).strip()
            cand_title = sep.group(2).strip()
            if cand_artist and cand_title:
                artist = cand_artist
                title = cand_title
    elif sep:
        left_compact = compact_artist_key(sep.group(1))
        artist_compact = compact_artist_key(artist)
        cand_title = sep.group(2).strip()
        if cand_title and left_compact and artist_compact and (
            left_compact == artist_compact
            or (len(left_compact) >= 4 and (left_compact in artist_compact or artist_compact in left_compact))
        ):
            title = cand_title
    return artist, title


_SSL_LOCK = RLock()
_CACHED_SSL_CONTEXT = None


def _ssl_context():
    global _CACHED_SSL_CONTEXT
    if _CACHED_SSL_CONTEXT is None:
        with _SSL_LOCK:
            if _CACHED_SSL_CONTEXT is None:
                try:
                    import certifi
                    _CACHED_SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
                except ImportError:
                    _CACHED_SSL_CONTEXT = ssl.create_default_context()
    return _CACHED_SSL_CONTEXT


def ytm_innertube_post(endpoint, payload, timeout=8):
    body_obj = {
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": "1.20241201.01.00",
                "hl": "pt",
                "gl": "BR",
            }
        }
    }
    body_obj.update(payload)
    body = json.dumps(body_obj).encode("utf-8")
    context = _ssl_context()
    req = Request(
        f"{YTM_INNERTUBE_BASE}{endpoint}?prettyPrint=false",
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Origin": "https://music.youtube.com",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        },
    )
    with build_opener(HTTPSHandler(context=context)).open(req, timeout=timeout) as response:
        return json.loads(response.read(4 * 1024 * 1024).decode("utf-8", errors="replace"))


def ytm_innertube_search(query, params):
    return ytm_innertube_post("search", {"query": query, "params": params})


def _join_runs(runs):
    if not isinstance(runs, list):
        return ""
    return "".join(r.get("text", "") for r in runs if isinstance(r, dict)).strip()


def _parse_ytm_responsive_row(row):
    if not isinstance(row, dict):
        return None
    vid = (row.get("playlistItemData") or {}).get("videoId")
    if not valid_id(vid):
        return None
    cols = row.get("flexColumns") or []
    title = ""
    if cols:
        title = _join_runs(((cols[0].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs"))
    artists = []
    album = None
    duration = None
    year = None
    fallback_parts = []
    if len(cols) > 1:
        runs = ((cols[1].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
        for r in runs:
            if not isinstance(r, dict):
                continue
            txt = (r.get("text") or "").strip()
            if not txt or txt in ("•", "&", ",", "·", "Música", "Song", "Vídeo", "Video"):
                continue
            page_type = (
                (((r.get("navigationEndpoint") or {}).get("browseEndpoint") or {})
                 .get("browseEndpointContextSupportedConfigs") or {})
                .get("browseEndpointContextMusicConfig") or {}
            ).get("pageType")
            if page_type == "MUSIC_PAGE_TYPE_ARTIST":
                artists.append(txt)
            elif page_type == "MUSIC_PAGE_TYPE_ALBUM" and not album:
                album = txt
            elif YEAR_RE.match(txt) and year is None:
                year = int(txt)
            else:
                parsed_dur = parse_duration_text(txt)
                if parsed_dur is not None:
                    duration = parsed_dur
                else:
                    fallback_parts.append(txt)
    if not artists and fallback_parts:
        # First non-metric metadata token on YTM song rows is the artist name when unlinkable.
        cand = fallback_parts[0]
        if not re.search(r"tocou|plays|views|visualiza", cand, re.I):
            artists.append(cand)
    return dict(
        id=vid,
        title=title,
        artists=artists,
        album=album,
        duration=duration,
        year=year,
    )


def _iter_ytm_shelf_rows(data):
    tabs = ((data.get("contents") or {}).get("tabbedSearchResultsRenderer") or {}).get("tabs") or []
    for tab in tabs:
        sections = (((tab.get("tabRenderer") or {}).get("content") or {}).get("sectionListRenderer") or {}).get("contents") or []
        for section in sections:
            shelf = section.get("musicShelfRenderer")
            if not isinstance(shelf, dict):
                continue
            for item in shelf.get("contents") or []:
                row = item.get("musicResponsiveListItemRenderer")
                if isinstance(row, dict):
                    yield row


def parse_ytm_song_rows(data):
    entries = []
    for row in _iter_ytm_shelf_rows(data):
        parsed = _parse_ytm_responsive_row(row)
        if parsed:
            entries.append(parsed)
    return entries


def parse_ytm_next_radio(data, seed_id):
    tabs = (
        (((data.get("contents") or {}).get("singleColumnMusicWatchNextResultsRenderer") or {})
         .get("tabbedRenderer") or {})
        .get("watchNextTabbedResultsRenderer") or {}
    ).get("tabs") or []
    entries = []
    seed_artist = ""
    seed_year = None
    related_browse_id = None
    tags = []
    genre_chips = []

    for tab in tabs:
        tr = tab.get("tabRenderer") if isinstance(tab, dict) else None
        if not isinstance(tr, dict):
            continue
        bid = ((tr.get("endpoint") or {}).get("browseEndpoint") or {}).get("browseId") or ""
        if isinstance(bid, str) and bid.startswith("MPTRt_") and not related_browse_id:
            related_browse_id = bid

        mqr = (tr.get("content") or {}).get("musicQueueRenderer")
        if not isinstance(mqr, dict):
            continue

        contents = ((mqr.get("content") or {}).get("playlistPanelRenderer") or {}).get("contents") or []
        for item in contents:
            if not isinstance(item, dict):
                continue
            pvr = item.get("playlistPanelVideoRenderer")
            if not isinstance(pvr, dict):
                pvr = ((item.get("playlistPanelVideoWrapperRenderer") or {}).get("primaryRenderer") or {}).get("playlistPanelVideoRenderer")
            if not isinstance(pvr, dict):
                continue
            vid = pvr.get("videoId")
            if not valid_id(vid):
                continue
            title = _join_runs((pvr.get("title") or {}).get("runs"))
            duration = parse_duration_text(_join_runs((pvr.get("lengthText") or {}).get("runs")))
            artists = []
            album = None
            year = None
            for r in (pvr.get("longBylineText") or {}).get("runs") or []:
                if not isinstance(r, dict):
                    continue
                txt = (r.get("text") or "").strip()
                if not txt or txt in ("•", "&", ",", "·", "e", "and"):
                    continue
                page_type = (
                    (((r.get("navigationEndpoint") or {}).get("browseEndpoint") or {})
                     .get("browseEndpointContextSupportedConfigs") or {})
                    .get("browseEndpointContextMusicConfig") or {}
                ).get("pageType")
                if page_type == "MUSIC_PAGE_TYPE_ARTIST":
                    artists.append(txt)
                elif page_type == "MUSIC_PAGE_TYPE_ALBUM" and not album:
                    album = txt
                elif YEAR_RE.match(txt) and year is None:
                    year = int(txt)
            if not artists:
                short_text = _join_runs((pvr.get("shortBylineText") or {}).get("runs"))
                primary = short_text.split("•")[0].strip()
                if primary and not re.search(r"tocou|plays|views|visualiza", primary, re.I):
                    artists.append(primary)
            if vid == seed_id:
                if not seed_artist and artists:
                    seed_artist = ", ".join(artists)
                if seed_year is None and year is not None:
                    seed_year = year
            entries.append(dict(id=vid, title=title, artists=artists, album=album, duration=duration, year=year))

        chips = ((mqr.get("subHeaderChipCloud") or {}).get("chipCloudRenderer") or {}).get("chips") or []
        for ch in chips:
            cr = ch.get("chipCloudChipRenderer") if isinstance(ch, dict) else None
            if not isinstance(cr, dict):
                continue
            label = _join_runs((cr.get("text") or {}).get("runs"))
            if not label:
                continue
            norm = normalize_text(label)
            if norm in GENERIC_RADIO_CHIPS:
                continue
            tags.append(label)
            if DECADE_CHIP_RE.match(norm) or norm in MOOD_RADIO_CHIPS:
                continue
            params = (
                ((((cr.get("navigationEndpoint") or {}).get("queueUpdateCommand") or {})
                  .get("fetchContentsCommand") or {})
                 .get("watchEndpoint") or {})
                .get("params") or ""
            ).strip()
            if params:
                genre_chips.append((label, params))

    return dict(
        entries=entries,
        seed_artist=seed_artist,
        seed_year=seed_year,
        related_browse_id=related_browse_id,
        subgenre_chip=genre_chips[-1] if genre_chips else None,
        tags=tags,
    )


def parse_ytm_related_browse(data):
    related_entries = []
    similar_artists = []
    seen_artists = set()
    sections = ((data.get("contents") or {}).get("sectionListRenderer") or {}).get("contents") or []
    for sec in sections:
        carousel = sec.get("musicCarouselShelfRenderer") if isinstance(sec, dict) else None
        if not isinstance(carousel, dict):
            continue
        hdr = normalize_text(
            _join_runs(((carousel.get("header") or {}).get("musicCarouselShelfBasicHeaderRenderer") or {}).get("title", {}).get("runs"))
        )
        is_similar_songs = any(tok in hdr for tok in ("goste", "you might also like", "similar song", "musicas parecid"))
        is_similar_artists = any(tok in hdr for tok in ("artistas parecid", "similar artist"))
        if not is_similar_songs and not is_similar_artists:
            continue
        for item in carousel.get("contents") or []:
            if not isinstance(item, dict):
                continue
            if is_similar_songs and isinstance(item.get("musicResponsiveListItemRenderer"), dict):
                parsed = _parse_ytm_responsive_row(item["musicResponsiveListItemRenderer"])
                if parsed:
                    related_entries.append(parsed)
            elif is_similar_artists and isinstance(item.get("musicTwoRowItemRenderer"), dict):
                name = _join_runs((item["musicTwoRowItemRenderer"].get("title") or {}).get("runs"))
                key = re.sub(r"[^a-z0-9]+", " ", normalize_text(name)).strip()
                if name and key and key not in seen_artists:
                    seen_artists.add(key)
                    similar_artists.append(name)
    return related_entries, similar_artists


def _artist_rank_score(name, subtitle, query):
    norm_name = re.sub(r"[^a-z0-9]+", "", normalize_text(name))
    norm_q = re.sub(r"[^a-z0-9]+", "", normalize_text(query))
    score = 0.0
    if norm_name and norm_q:
        if norm_name == norm_q:
            score += 100.0
        elif norm_name.startswith(norm_q):
            score += 65.0
        elif norm_q in norm_name:
            score += 40.0
    sub_low = normalize_text(subtitle or "")
    if "ouvintes mensais" in sub_low or "monthly" in sub_low:
        score += 30.0
        if " mi " in f" {sub_low} " or " m " in f" {sub_low} ":
            score += 20.0
        elif " mil " in f" {sub_low} " or " k " in f" {sub_low} ":
            score += 10.0
    elif "inscritos" in sub_low or "subscribers" in sub_low:
        score += 5.0
    return score


def parse_ytm_artist_rows(data, query, limit=12):
    ranked = {}
    for row in _iter_ytm_shelf_rows(data):
        cols = row.get("flexColumns") or []
        if not cols:
            continue
        runs0 = ((cols[0].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
        name = "".join(r.get("text", "") for r in runs0 if isinstance(r, dict)).strip()
        if not name:
            continue
        subtitle = ""
        if len(cols) > 1:
            runs1 = ((cols[1].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
            subtitle = "".join(r.get("text", "") for r in runs1 if isinstance(r, dict)).replace("\u00a0", " ").strip()
        thumbs = (((row.get("thumbnail") or {}).get("musicThumbnailRenderer") or {}).get("thumbnail") or {}).get("thumbnails") or []
        image = thumbs[-1].get("url") if thumbs and isinstance(thumbs[-1], dict) else None
        key = re.sub(r"[^a-z0-9]+", " ", normalize_text(name)).strip()
        if not key:
            continue
        score = _artist_rank_score(name, subtitle, query)
        existing = ranked.get(key)
        if existing is None or score > existing[0]:
            ranked[key] = (score, dict(name=name, subtitle=subtitle or "Artista", image=image))
    ordered = sorted(ranked.values(), key=lambda pair: pair[0], reverse=True)
    return [item for _, item in ordered[:limit]]


def deezer_artist_search(query, limit=12):
    context = _ssl_context()
    url = f"https://api.deezer.com/search/artist?q={quote(query)}&limit={min(max(limit, 1), 20)}"
    req = Request(url, headers={"User-Agent": "Stormusic/1.4", "Accept": "application/json"})
    with build_opener(HTTPSHandler(context=context)).open(req, timeout=6) as response:
        payload = json.loads(response.read(1024 * 1024).decode("utf-8", errors="replace"))
    out = []
    seen = set()
    for row in payload.get("data") or []:
        if not isinstance(row, dict):
            continue
        name = text(row.get("name")).strip()
        key = re.sub(r"[^a-z0-9]+", " ", normalize_text(name)).strip()
        if not name or not key or key in seen:
            continue
        seen.add(key)
        fans = row.get("nb_fan") if isinstance(row.get("nb_fan"), int) and row.get("nb_fan") > 0 else 0
        if fans >= 1_000_000:
            sub = f"{fans / 1_000_000:.1f} mi fãs"
        elif fans >= 1_000:
            sub = f"{round(fans / 1_000)} mil fãs"
        else:
            sub = "Artista"
        image = row.get("picture_medium") or row.get("picture") or None
        out.append(dict(name=name, subtitle=sub, image=image))
        if len(out) >= limit:
            break
    return out


def parse_spotify_playlist_id(value):
    trimmed = (value or "").strip()
    if not trimmed:
        return None
    if SPOTIFY_PLAYLIST_ID_RE.fullmatch(trimmed):
        return trimmed
    if trimmed.lower().startswith("spotify:playlist:"):
        cand = trimmed.split(":")[-1]
        return cand if SPOTIFY_PLAYLIST_ID_RE.fullmatch(cand) else None
    parsed = urlsplit(trimmed if trimmed.startswith(("http://", "https://")) else "https://" + trimmed)
    host = (parsed.hostname or "").lower()
    if not (host == "spotify.com" or host.endswith(".spotify.com")):
        return None
    match = SPOTIFY_URL_PLAYLIST_RE.search(parsed.path or "")
    return match.group(1) if match else None


def fetch_spotify_public_playlist(value):
    playlist_id = parse_spotify_playlist_id(value)
    if not playlist_id:
        raise EngineError("Link de playlist do Spotify inválido. Use um link como https://open.spotify.com/playlist/...", 400)
    context = _ssl_context()
    req = Request(
        f"https://open.spotify.com/embed/playlist/{playlist_id}",
        headers={
            "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        },
    )
    try:
        with build_opener(HTTPSHandler(context=context)).open(req, timeout=12) as response:
            html = response.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
    except HTTPError as error:
        if error.code == 404:
            raise EngineError("Playlist não encontrada ou privada no Spotify.", 404) from error
        raise EngineError(f"O Spotify retornou HTTP {error.code}. Tente novamente.", 502) from error
    except URLError as error:
        raise NetworkError("Não foi possível acessar o Spotify. Verifique sua conexão.") from error

    match = SPOTIFY_NEXT_DATA_RE.search(html)
    if not match:
        raise EngineError("Não foi possível ler esta playlist do Spotify. Verifique se ela está pública.", 502)
    try:
        payload = json.loads(match.group(1))
    except ValueError as error:
        raise EngineError("Resposta inesperada do Spotify ao carregar a playlist.", 502) from error

    entity = (((payload.get("props") or {}).get("pageProps") or {}).get("state") or {}).get("data") or {}
    entity = entity.get("entity") if isinstance(entity, dict) else None
    if not isinstance(entity, dict):
        raise EngineError("Playlist não encontrada ou privada no Spotify.", 404)

    name = str(entity.get("name") or entity.get("title") or "Playlist do Spotify").strip()
    description = str(entity.get("description") or "").strip() or None
    owner = str(entity.get("subtitle") or "").strip() or None
    raw_tracks = entity.get("trackList") if isinstance(entity.get("trackList"), list) else []
    tracks = []
    seen = set()
    for item in raw_tracks:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        artist = str(item.get("subtitle") or "").replace("\u00a0", " ").strip()
        if not title or not artist:
            continue
        uri = item.get("uri") if isinstance(item.get("uri"), str) and item.get("uri").startswith("spotify:track:") else None
        dedup = uri or f"{artist.lower()}::{title.lower()}"
        if dedup in seen:
            continue
        seen.add(dedup)
        dur_ms = item.get("duration") if isinstance(item.get("duration"), (int, float)) and item.get("duration") > 0 else 0
        entry = dict(title=title, artist=artist)
        if uri:
            entry["uri"] = uri
        if dur_ms:
            entry["durationSec"] = round(dur_ms / 1000)
        tracks.append(entry)

    if not tracks:
        raise EngineError("A playlist do Spotify está vazia ou não tem faixas acessíveis.", 404)
    result = dict(id=playlist_id, name=name, tracks=tracks, truncated=len(tracks) >= 100)
    if description:
        result["description"] = description
    if owner:
        result["owner"] = owner
    return result


SPOTIFY_EDITION_RE = re.compile(
    r"\s*(?:[-–—]\s*(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?|"
    r"\((?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?\)|"
    r"\[(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?\]|"
    r"\((?:deluxe|bonus track|explicit|clean|single version|album version|radio edit|mono|stereo)\)|"
    r"[-–—]\s*(?:single version|album version|radio edit|mono|stereo|bonus track))",
    re.I,
)
SPOTIFY_FEAT_RE = re.compile(
    r"\s*(?:\((?:feat\.?|ft\.?|featuring|with)\s+[^)]+\)|\[(?:feat\.?|ft\.?|featuring|with)\s+[^\]]+\]|(?:feat\.?|ft\.?|featuring)\s+.+)$",
    re.I,
)
SPOTIFY_KARAOKE_RE = re.compile(
    r"\b(karaoke|backing track|playback|minus one|no vocals?|without vocals?|sem (?:voz|vocal)|beat only)\b",
    re.I,
)


def _norm_loose(value):
    if not isinstance(value, str) or not value:
        return ""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value).lower()).strip()


def _token_overlap(a, b):
    sa = {w for w in a.split() if len(w) >= 2}
    sb = {w for w in b.split() if len(w) >= 2}
    if sa and sb:
        common = len(sa & sb)
        if common:
            return common / max(len(sa), len(sb))
    ca = re.sub(r"\s+", "", a)
    cb = re.sub(r"\s+", "", b)
    if not ca or not cb:
        return 0.0
    if ca == cb:
        return 1.0
    if min(len(ca), len(cb)) >= 2 and (ca in cb or cb in ca):
        return min(len(ca), len(cb)) / max(len(ca), len(cb))
    if len(ca) < 2 or len(cb) < 2:
        return 0.0
    ba = {ca[i:i + 2] for i in range(len(ca) - 1)}
    bb = {cb[i:i + 2] for i in range(len(cb) - 1)}
    return len(ba & bb) / max(len(ba), len(bb))


def build_spotify_search_queries(ref):
    artist = re.sub(r"\s+", " ", text(ref.get("artist"))).strip()
    title = re.sub(r"\s+", " ", text(ref.get("title"))).strip()
    primary_artist = re.split(r",|&|\bfeat\.?\b|\bft\.?\b", artist, flags=re.I)[0].strip() or artist
    clean_title = re.sub(r"\s+", " ", SPOTIFY_FEAT_RE.sub(" ", SPOTIFY_EDITION_RE.sub(" ", title))).strip()
    core_title = re.sub(r"\s+", " ", re.sub(r"\s+[-–—|:]\s+.*$", " ", BRACKETED_QUALIFIER_RE.sub(" ", clean_title))).strip()
    out = []

    def push(q):
        q = re.sub(r"\s+", " ", q).strip()[:160]
        if len(q) >= 2 and not any(existing.lower() == q.lower() for existing in out):
            out.append(q)

    if clean_title:
        push(f"{primary_artist} {clean_title}")
    push(f"{artist} {title}")
    if len(title) <= 4 and ref.get("album"):
        push(f"{primary_artist} {title} {text(ref.get('album'))}")
    elif core_title and len(core_title) >= 2 and core_title.lower() != clean_title.lower():
        push(f"{primary_artist} {core_title}")
    return out[:2]


def score_spotify_hit(ref, hit):
    if not hit or not valid_id(hit.get("id")):
        return -math.inf
    ref_title = text(ref.get("title"))
    ref_artist = text(ref.get("artist"))
    ref_album = text(ref.get("album"))
    hit_title = text(hit.get("title"))
    hit_artist = text(hit.get("artist"))
    hit_album = text(hit.get("album"))
    ref_tn = _norm_loose(ref_title)
    hit_tn = _norm_loose(hit_title)
    if SPOTIFY_KARAOKE_RE.search(hit_tn) and not SPOTIFY_KARAOKE_RE.search(ref_tn):
        return -math.inf
    if not is_likely_live_or_audience(ref_title, ref_artist, ref_album) and is_likely_live_or_audience(hit_title, hit_artist, hit_album):
        return -math.inf
    if not is_unwanted_instrumental(ref_title, ref_artist) and is_unwanted_instrumental(hit_title, hit_artist):
        return -math.inf
    if not is_likely_derivative_edit(ref_title) and is_likely_derivative_edit(hit_title):
        return -math.inf

    target_key = song_dedup_key(ref_title, ref_artist)
    hit_key = song_dedup_key(hit_title, hit_artist)
    target_t = target_key.split("::", 1)[1] if "::" in target_key else ref_tn
    hit_t = hit_key.split("::", 1)[1] if "::" in hit_key else hit_tn
    if not target_t or not hit_t:
        return -math.inf

    score = 0.0
    if hit_t == target_t or hit_tn == ref_tn:
        score += 6.0
    elif min(len(hit_t), len(target_t)) >= 2 and (hit_t in target_t or target_t in hit_t):
        score += 4.3
    else:
        overlap = max(_token_overlap(target_t, hit_t), _token_overlap(ref_tn, hit_tn))
        if overlap < 0.42:
            return -math.inf
        score += overlap * 3.8

    target_a = compact_artist_key(ref_artist)
    hit_a = compact_artist_key(hit_artist)
    ref_an = _norm_loose(ref_artist)
    hit_an = _norm_loose(hit_artist)
    if (target_a and hit_a and (target_a == hit_a or (min(len(target_a), len(hit_a)) >= 4 and (target_a in hit_a or hit_a in target_a)))) or (ref_an and ref_an == hit_an):
        score += 5.0
    elif ref_an and hit_an and (ref_an in hit_an or hit_an in ref_an):
        score += 3.6
    else:
        ao = _token_overlap(ref_an, hit_an)
        if ao >= 0.45:
            score += ao * 3.2
        elif len(ref_an) >= 2 and ref_an in hit_tn:
            score += 2.2
        else:
            score -= 3.0

    ref_remix = bool(re.search(r"\bremix\b", ref_tn))
    hit_remix = bool(re.search(r"\bremix\b", hit_tn))
    if ref_remix and hit_remix:
        score += 1.4
    elif ref_remix != hit_remix:
        score -= 1.2

    if ref_album and hit_album:
        ra, ha = _norm_loose(ref_album), _norm_loose(hit_album)
        if ra and ha and (ra == ha or _token_overlap(ra, ha) >= 0.6):
            score += 1.1

    ref_dur = ref.get("durationSec") or 0
    hit_dur = hit.get("duration") or 0
    if ref_dur > 30 and hit_dur > 30:
        diff = abs(hit_dur - ref_dur)
        if diff <= 5:
            score += 2.0
        elif diff <= 15:
            score += 1.0
        elif diff > 45:
            score -= 2.5
    return score


def open_audio(source, offset=0):
    headers = dict(source.get("headers") or {})
    # YouTube's googlevideo CDN throttles non-ranged GETs to ~30 KB/s; sending a byte Range unlocks full speed and resume.
    headers["Range"] = f"bytes={max(0, int(offset))}-"
    return build_opener(HTTPSHandler(context=_ssl_context()), AudioRedirect()).open(
        Request(source["url"], headers=headers), timeout=20)


class Engine:
    def __init__(self, directory, quickjs):
        self.directory = Path(directory)
        self.directory.mkdir(exist_ok=True)
        self.quickjs = quickjs
        self.lock = RLock()
        self._priority_cond = Condition(self.lock)
        self._foreground_resolves = 0
        self._thread_clients = thread_local()
        self.resolving = {}
        self.state_path = self.directory / "library.json"
        self.tracks = {}
        self.removed = set()
        self.retired = {}
        self.retired_songs = {}
        self.unplayable = {}
        self.repeat_days = 1
        self.plan = []
        self.last_run = 0
        self.run_status = ""
        self.current = None
        self.active_downloads = set()
        self.running = False
        self.cache = {}
        self.related_cache = {}
        self.radio_cache = {}
        self.spotify_sync_path = self.directory / "spotify_sync.json"
        self.spotify_queue = []
        self.spotify_results = []
        self.spotify_running = False
        self.spotify_paused = False
        self.spotify_backoff_until = 0.0
        self.spotify_backoff_timer = None
        self.spotify_last_error = None
        self.spotify_done_count = 0
        self.spotify_total_count = 0
        self.spotify_active_kind = None
        self.spotify_active_playlist_id = None
        self.spotify_active_playlist_name = None
        self.spotify_query_cache = {}
        if self.spotify_sync_path.exists():
            try:
                sp = json.loads(self.spotify_sync_path.read_text(encoding="utf-8"))
                if isinstance(sp, dict):
                    self.spotify_queue = [x for x in (sp.get("queue") or []) if isinstance(x, dict) and x.get("key")]
                    self.spotify_results = [x for x in (sp.get("results") or []) if isinstance(x, dict) and x.get("key")]
                    self.spotify_paused = bool(sp.get("paused", False))
                    self.spotify_done_count = int(sp.get("done") or 0)
                    self.spotify_total_count = int(sp.get("total") or (self.spotify_done_count + len(self.spotify_queue)))
            except Exception:
                pass
        if self.state_path.exists():
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            self.tracks = state["tracks"]
            self.removed = set(state["removed"])
            self.retired = state.get("retired", {})
            raw_retired_songs = state.get("retiredSongs") or {}
            if isinstance(raw_retired_songs, dict):
                self.retired_songs = {
                    key: at for key, at in raw_retired_songs.items()
                    if isinstance(key, str) and key and isinstance(at, (int, float))
                }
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
                                         retired=self.retired, retiredSongs=self.retired_songs,
                                         unplayableV2=self.unplayable, repeatDays=self.repeat_days,
                                         lastRunAt=self.last_run, lastRunStatus=self.run_status)), encoding="utf-8")
        os.replace(draft, self.state_path)

    def _get_youtube_client(self, cache_key, options):
        from yt_dlp import YoutubeDL

        pool = getattr(self._thread_clients, "pool", None)
        if pool is None:
            pool = self._thread_clients.pool = {}
        client = pool.get(cache_key)
        if client is None:
            client = YoutubeDL(dict(quiet=True, logger=Quiet(), skip_download=True,
                                    socket_timeout=6, retries=0, extractor_retries=0,
                                    js_runtimes={"quickjs": {"path": self.quickjs}}, **options),
                               auto_init=False)
            client.add_info_extractor(youtube_audio_extractor())
            pool[cache_key] = client
        return client

    def _map_extract_error(self, failure):
        reason = str(failure).lower()
        if re.search(r"timed out|name or service not known|temporary failure in name resolution|network is unreachable|connection reset|connection refused|failed to establish a new connection|urlopen error|nodename nor servname|getaddrinfo", reason):
            return NetworkError("Não foi possível conectar ao YouTube. Verifique a conexão.")
        if re.search(r"video unavailable|video is unavailable|this video isn't available|private video|this video is not available|this video is private|this video has been removed|video is no longer available|removed by the uploader|uploader has not made this video available|account associated with this video has been terminated|copyright|members-only|join this channel|requires payment|not available in your country|blocked it in your country|video has been removed|premieres in|live event will begin|live stream recording is not available|upcoming live event", reason):
            return TrackUnavailable("Faixa indisponível.")
        if re.search(r"sign in to confirm your age|age-restricted", reason):
            return FormatUnavailable("Faixa com restrição de idade neste cliente.")
        if re.search(r"403|429|not a bot|po token", reason):
            return ClientBlocked("O YouTube recusou esta conexão. Tente outra rede.")
        if re.search(r"requested format|no video formats|signature|challenge|unsupported client|sabr|nsig", reason):
            return FormatUnavailable("Áudio indisponível. Verifique se há uma atualização do Stormusic.")
        return EngineError("Não foi possível obter dados do YouTube. Verifique a conexão e tente de novo.")

    def extract(self, url, extractor=None, **options):
        from yt_dlp import YoutubeDL
        from yt_dlp.utils import DownloadError, ExtractorError

        if extractor == "Youtube":
            cache_key = json.dumps(options, sort_keys=True, default=str)
            client = self._get_youtube_client(cache_key, options)
            try:
                return client.extract_info(url, download=False, ie_key=extractor)
            except (DownloadError, ExtractorError) as failure:
                raise self._map_extract_error(failure) from failure

        with YoutubeDL(dict(quiet=True, logger=Quiet(), skip_download=True,
                            socket_timeout=8, retries=0, extractor_retries=0,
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
                raise self._map_extract_error(failure) from failure

    def _wait_for_foreground_priority(self, max_wait=4.0):
        deadline = time.monotonic() + max_wait
        with self._priority_cond:
            while self._foreground_resolves > 0:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return
                self._priority_cond.wait(timeout=min(0.25, remaining))

    def resolve(self, ident, refresh=False, local_only=False, fast_only=False, skip_fast=False, for_download=False):
        if not valid_id(ident):
            raise EngineError("ID inválido.", 400)
        is_foreground = not for_download and not fast_only
        if not is_foreground and not local_only:
            self._wait_for_foreground_priority(max_wait=1.5 if fast_only else 4.0)
        with self.lock:
            if ident in self.removed:
                raise EngineError("Faixa removida.", 404)
            if self.is_unplayable(ident):
                raise TrackUnavailable("Faixa indisponível.")
            track = self.tracks.get(ident, {})
            target = self.audio_path(ident)
            if track.get("status") == "done" and target.is_file() and target.stat().st_size > 0:
                ext = track.get("ext") or target.suffix.lstrip(".")
                codec = track.get("codec") or audio_codec_label("", ext)
                sample_rate = track.get("sampleRate") or (48000 if codec == "Opus" else 44100)
                bitrate = track.get("bitrate") or 0
                return dict(file=str(target), duration=track["duration"], loudnessDb=track.get("loudnessDb"),
                            codec=codec, bitrate=bitrate, sampleRate=sample_rate, source="Baixada no Android")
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
                if is_foreground:
                    self._foreground_resolves += 1
        if pending is not None:
            return pending.result()
        try:
            # Keep fast visionos first (even on refresh when re-signing an expired URL),
            # fall back directly to full default extraction before legacy clients.
            if fast_only:
                strategies = [(True, None), (False, "android_vr")]
                budget = RESOLVE_BUDGET_PREFETCH_SEC
            elif skip_fast:
                strategies = [(False, None), (False, "android_vr"), (False, "tv")]
                budget = RESOLVE_BUDGET_DOWNLOAD_SEC if for_download else RESOLVE_BUDGET_PLAY_SEC
            else:
                strategies = [(True, None), (False, None), (False, "android_vr"), (False, "tv")]
                budget = RESOLVE_BUDGET_DOWNLOAD_SEC if for_download else RESOLVE_BUDGET_PLAY_SEC
            deadline = time.monotonic() + budget
            result = None
            last_error = None
            blocked_failures = 0
            tried = 0
            for fast, client in strategies:
                if tried > 0 and time.monotonic() >= deadline:
                    break
                tried += 1
                try:
                    result = self.extract_audio(ident, fast=fast, client=client)
                    break
                except TrackUnavailable:
                    self.mark_unplayable(ident)
                    raise
                except NetworkError:
                    raise
                except ClientBlocked as failure:
                    blocked_failures += 1
                    last_error = failure
                    # If two distinct clients are blocked with 403/429, stop hammering YouTube.
                    if blocked_failures >= 2:
                        break
                except FormatUnavailable as failure:
                    last_error = failure
                except EngineError as failure:
                    last_error = failure
            if result is None:
                # Never quarantine tracks on transient FormatUnavailable/ClientBlocked errors
                # (e.g. temporary YouTube IP throttling returns "Requested format is not available").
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
            with self._priority_cond:
                del self.resolving[ident]
                if is_foreground:
                    self._foreground_resolves = max(0, self._foreground_resolves - 1)
                    if self._foreground_resolves == 0:
                        self._priority_cond.notify_all()

    def extract_audio(self, ident, fast=False, client=None):
        # Media3 can decode progressive AAC and Opus directly, including existing M4A downloads.
        if client == "android_vr":
            options = {"extractor_args": {"youtube": {"player_client": ["android_vr"], "skip": ["dash", "hls"],
                                                      "player_skip": ["initial_data"]}}}
        elif client == "tv":
            options = {"extractor_args": {"youtube": {"player_client": ["tv"], "skip": ["dash", "hls"],
                                                      "player_skip": ["initial_data"]}}}
        elif fast:
            options = {"extractor_args": {"youtube": {"player_client": ["visionos"], "skip": ["dash", "hls"],
                                                      "player_skip": ["initial_data"]}}}
        else:
            options = {}
        info = self.extract("https://www.youtube.com/watch?v=" + ident, extractor="Youtube",
                            noplaylist=True, format=AUDIO_FORMAT_SELECTOR, **options)
        if info.get("is_live") or info.get("was_live") or info.get("live_status") in ("is_live", "is_upcoming", "was_live", "post_live"):
            raise TrackUnavailable("Transmissões ao vivo não são suportadas.")
        if is_audience_info(info):
            raise TrackUnavailable("Faixa ao vivo ou com plateia ignorada.")
        url = info.get("url", "")
        if not url or not audio_url(url):
            raise FormatUnavailable("A fonte não retornou áudio compatível.")
        expires = parse_qs(urlsplit(url).query).get("expire", [""])[0]
        raw_artist = info.get("artists") or info.get("artist") or info.get("creator")
        resolved_artist, resolved_title = extract_artist_and_title(
            info.get("track") or info.get("title") or "",
            raw_artist,
            info.get("channel") or info.get("uploader") or "",
        )
        ext = "webm" if info.get("ext") == "webm" else "m4a"
        codec = audio_codec_label(info.get("acodec"), ext)
        bitrate = round(positive_number(info.get("abr") or info.get("tbr")))
        sample_rate = int(positive_number(info.get("asr"))) or (48000 if codec == "Opus" else 44100)
        drc = "drc" in str(info.get("format_id") or "").lower() or "DRC" in str(info.get("format_note") or "")
        return dict(url=url, ext=ext,
                    client="visionos" if fast else (client or "default"),
                    codec=codec, bitrate=bitrate, sampleRate=sample_rate, drc=drc,
                    loudnessDb=source_loudness(info.get("stormusic_loudness_db")), duration=positive_number(info.get("duration")), source="Motor Android",
                    artist=resolved_artist or None, title=resolved_title or None,
                    headers=dict(info.get("http_headers", {})), expires=(int(expires) if expires.isdecimal() else time.time() + 600) - 60)

    def search_artists(self, value, limit=12):
        results = []
        seen = set()
        try:
            ytm_data = ytm_innertube_search(value, YTM_ARTISTS_PARAMS)
            for item in parse_ytm_artist_rows(ytm_data, value, limit):
                key = re.sub(r"[^a-z0-9]+", " ", normalize_text(item["name"])).strip()
                if key and key not in seen:
                    seen.add(key)
                    results.append(item)
        except Exception:
            pass
        if len(results) < min(limit, 5):
            try:
                for item in deezer_artist_search(value, limit):
                    key = re.sub(r"[^a-z0-9]+", " ", normalize_text(item["name"])).strip()
                    if key and key not in seen:
                        seen.add(key)
                        results.append(item)
                    if len(results) >= limit:
                        break
            except Exception:
                pass
        return results[:limit]

    def _filter_music_entries(self, entries, limit, official_only, seen, filter_derivative_edits=False):
        results = []
        by_song = {}
        for entry in entries:
            if not entry:
                continue
            ident = entry.get("id")
            raw_title = text(entry.get("title")).strip()
            channel = text(entry.get("channel") or entry.get("uploader"))
            album = text(entry.get("album")) or None
            availability = entry.get("availability")
            duration = positive_number(entry.get("duration"))
            if (not valid_id(ident) or ident in seen or ident in self.removed or self.is_unplayable(ident)
                    or not raw_title or DEAD_TITLE_RE.match(raw_title)
                    or entry.get("is_live") or entry.get("was_live")
                    or entry.get("live_status") in ("is_live", "is_upcoming", "was_live", "post_live")
                    or availability in ("private", "premium_only", "subscriber_only", "needs_auth", "unlisted")
                    or (duration and (duration < 45 or duration > 720))
                    or is_unwanted_instrumental(raw_title, channel)
                    or is_likely_live_or_audience(raw_title, channel, album or "")
                    or (filter_derivative_edits and is_likely_derivative_edit(raw_title))):
                continue
            is_topic = channel.endswith(" - Topic")
            if official_only and not (is_topic or "vevo" in channel.lower()):
                continue
            raw_artists = entry.get("artists") or entry.get("artist") or entry.get("creator")
            clean_artist, title = extract_artist_and_title(raw_title, raw_artists, channel)
            item = dict(id=ident, title=title, artist=clean_artist, album=album, duration=duration or None)
            year = entry.get("year")
            if isinstance(year, int) and 1900 <= year <= 2100:
                item["year"] = year
            seen.add(ident)
            key = song_dedup_key(title, clean_artist)
            existing = by_song.get(key) if key else None
            if existing is not None:
                if (is_topic and not results[existing][1]) or (clean_artist and not results[existing][0].get("artist")):
                    results[existing] = (item, is_topic)
                continue
            if len(results) < limit:
                if key:
                    by_song[key] = len(results)
                results.append((item, is_topic))
        return [item for item, _ in results]

    @staticmethod
    def _same_primary_artist(a, b):
        ca = compact_artist_key(a)
        cb = compact_artist_key(b)
        if not ca or not cb:
            return False
        if ca == cb:
            return True
        return min(len(ca), len(cb)) >= 4 and (ca in cb or cb in ca)

    def radio_music(self, seed_id, limit=40):
        cache_key = (seed_id, limit)
        now = time.time()
        with self.lock:
            cached = self.radio_cache.get(cache_key)
            if cached and cached[0] > now:
                return cached[1]

        try:
            next_data = ytm_innertube_post("next", {
                "videoId": seed_id,
                "playlistId": f"RDAMVM{seed_id}",
                "isAudioOnly": True,
                "enablePersistentPlaylistPanel": True,
            })
            parsed = parse_ytm_next_radio(next_data, seed_id)
            up_next = self._filter_music_entries(parsed["entries"], max(limit, 40), False, {seed_id}, filter_derivative_edits=True)
            if up_next:
                related = []
                similar_artists = []
                subgenre_tracks = []
                related_bid = parsed["related_browse_id"]
                subgenre_chip = parsed["subgenre_chip"]

                def fetch_browse():
                    if not related_bid:
                        return [], []
                    bdata = ytm_innertube_post("browse", {"browseId": related_bid}, timeout=7)
                    rel_entries, sim_artists = parse_ytm_related_browse(bdata)
                    return (
                        self._filter_music_entries(rel_entries, 25, False, {seed_id}, filter_derivative_edits=True),
                        sim_artists[:12],
                    )

                def fetch_subgenre():
                    if not subgenre_chip:
                        return []
                    sdata = ytm_innertube_post("next", {
                        "videoId": seed_id,
                        "playlistId": f"RDAMVM{seed_id}",
                        "params": subgenre_chip[1],
                        "isAudioOnly": True,
                        "enablePersistentPlaylistPanel": True,
                    }, timeout=7)
                    sparsed = parse_ytm_next_radio(sdata, seed_id)
                    return self._filter_music_entries(sparsed["entries"], max(limit, 40), False, {seed_id}, filter_derivative_edits=True)

                with ThreadPoolExecutor(max_workers=2) as pool:
                    fut_browse = pool.submit(fetch_browse)
                    fut_sub = pool.submit(fetch_subgenre)
                    try:
                        related, similar_artists = fut_browse.result()
                    except Exception:
                        pass
                    try:
                        subgenre_tracks = fut_sub.result()
                    except Exception:
                        pass

                same_artist_tracks = []
                seed_artist = parsed["seed_artist"]
                if seed_artist:
                    same_ids = {
                        item["id"]
                        for group in (up_next, related, subgenre_tracks)
                        for item in group
                        if self._same_primary_artist(item.get("artist", ""), seed_artist)
                    }
                    if len(same_ids) < 3:
                        try:
                            sdata = ytm_innertube_search(seed_artist, YTM_SONGS_PARAMS)
                            studio_hits = self._filter_music_entries(parse_ytm_song_rows(sdata), 12, False, {seed_id}, filter_derivative_edits=True)
                            same_artist_tracks = [h for h in studio_hits if self._same_primary_artist(h.get("artist", ""), seed_artist)][:6]
                        except Exception:
                            pass

                merged = []
                seen_merged = set()
                for group in (up_next, related, subgenre_tracks, same_artist_tracks):
                    for item in group:
                        if item["id"] in seen_merged:
                            continue
                        seen_merged.add(item["id"])
                        merged.append(item)
                        if len(merged) >= limit:
                            break
                    if len(merged) >= limit:
                        break

                bundle = dict(
                    results=merged,
                    radio=dict(
                        seedArtist=seed_artist,
                        seedYear=parsed["seed_year"],
                        subgenre=subgenre_chip[0] if subgenre_chip else None,
                        tags=parsed["tags"][:12],
                        similarArtists=similar_artists,
                        upNext=up_next,
                        related=related,
                        subgenreTracks=subgenre_tracks,
                        sameArtistTracks=same_artist_tracks,
                    ),
                )
                with self.lock:
                    if len(self.radio_cache) >= 64:
                        self.radio_cache.pop(next(iter(self.radio_cache)))
                    self.radio_cache[cache_key] = (time.time() + 21600, bundle)
                return bundle
        except Exception:
            pass

        fallback = self.search("related", seed_id, limit)
        bundle = dict(results=fallback)
        if fallback:
            with self.lock:
                if len(self.radio_cache) >= 64:
                    self.radio_cache.pop(next(iter(self.radio_cache)))
                self.radio_cache[cache_key] = (time.time() + 21600, bundle)
        return bundle

    def search(self, kind, value, limit):
        fetch_window = min(max(limit * 3, 25), 60)
        seen = {value} if kind == "related" else set()
        if kind == "search":
            # Primary fast path: YouTube Music Innertube returns full artist, album, and duration metadata.
            try:
                ytm_data = ytm_innertube_search(value, YTM_SONGS_PARAMS)
                ytm_hits = self._filter_music_entries(parse_ytm_song_rows(ytm_data), limit, False, set(seen))
                if ytm_hits:
                    return ytm_hits
            except Exception as err:
                if _is_rate_limit_http(err):
                    raise ClientBlocked() from err
            urls = ["https://music.youtube.com/search?q=" + quote(value) + "#songs", f"ytsearch{fetch_window}:{value}"]
        else:
            cache_key = (value, limit)
            now = time.time()
            with self.lock:
                cached = self.related_cache.get(cache_key)
                if cached and cached[0] > now:
                    return cached[1]
            # Primary fast path: YouTube Music Innertube /next (RDAMVM) returns 50 studio tracks with full metadata (~4x faster than yt-dlp).
            try:
                next_data = ytm_innertube_post("next", {
                    "videoId": value,
                    "playlistId": f"RDAMVM{value}",
                    "isAudioOnly": True,
                    "enablePersistentPlaylistPanel": True,
                })
                parsed = parse_ytm_next_radio(next_data, value)
                ytm_hits = self._filter_music_entries(parsed["entries"], limit, False, set(seen), filter_derivative_edits=True)
                if ytm_hits:
                    with self.lock:
                        if len(self.related_cache) >= 96:
                            self.related_cache.pop(next(iter(self.related_cache)))
                        self.related_cache[cache_key] = (time.time() + 21600, ytm_hits)
                    return ytm_hits
            except Exception as err:
                if _is_rate_limit_http(err):
                    raise ClientBlocked() from err
            urls = [f"https://music.youtube.com/watch?v={value}&list=RDAMVM{value}",
                    f"https://www.youtube.com/watch?v={value}&list=RD{value}"]
        last_error = None
        for index, url in enumerate(urls):
            try:
                songs = kind == "search" and index == 0
                if songs:
                    params = dict(extractor="YoutubeMusicSearchURL", extract_flat=True, playlistend=fetch_window)
                    try:
                        data = self.extract(url, extractor_args={"youtubetab": {"skip": ["webpage"]}}, **params)
                    except (ClientBlocked, NetworkError):
                        raise
                    except EngineError:
                        data = self.extract(url, **params)
                else:
                    data = self.extract(url, extract_flat=True, playlistend=fetch_window)
                entries = data.get("entries") or []
                last_error = None
            except (ClientBlocked, NetworkError):
                raise
            except EngineError as failure:
                last_error = failure
                continue
            filtered = self._filter_music_entries(entries, limit, bool(index), seen, filter_derivative_edits=(kind == "related"))
            if filtered:
                if kind == "related":
                    with self.lock:
                        if len(self.related_cache) >= 96:
                            self.related_cache.pop(next(iter(self.related_cache)))
                        self.related_cache[(value, limit)] = (time.time() + 21600, filtered)
                return filtered
        if last_error:
            raise last_error
        return []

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
            self.retired_songs = {key: at for key, at in self.retired_songs.items() if at > now - 10 * DAY * 1000}
            cutoff = now - self.repeat_days * DAY * 1000
            incoming = {}
            seen_songs = set()
            for track in raw:
                ident = track["id"]
                if ident in incoming or ident in self.removed or self.is_unplayable(ident):
                    continue
                t_title = text(track.get("title"))
                t_artist = text(track.get("artist"))
                t_album = text(track.get("album"))
                if is_likely_live_or_audience(t_title, t_artist, t_album):
                    continue
                if self.repeat_days > 0 and self.retired.get(ident, 0) > cutoff:
                    continue
                skey = song_dedup_key(t_title, t_artist)
                if skey:
                    if self.repeat_days > 0 and self.retired_songs.get(skey, 0) > cutoff:
                        continue
                    if skey in seen_songs:
                        continue
                    seen_songs.add(skey)
                incoming[ident] = self.metadata(track)
            self.plan = list(incoming)
            for ident in list(self.tracks):
                if (ident != self.current and ident not in self.active_downloads
                        and ident not in incoming and self.tracks[ident]["status"] != "done"):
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
            track = self.tracks.get(ident)
            if track is None:
                return
            skey = song_dedup_key(track.get("title", ""), track.get("artist", ""))
            self.audio_path(ident).unlink(missing_ok=True)
            self.tracks.pop(ident)
            self.plan = [item for item in self.plan if item != ident]
            self.retired[ident] = at
            if skey:
                self.retired_songs[skey] = at
            self.save()

    def delete(self, ident):
        with self.lock:
            self.audio_path(ident).unlink(missing_ok=True)
            self.tracks.pop(ident, None)
            self.removed.add(ident)
            self.cache.pop(ident, None)
            self.plan = [item for item in self.plan if item != ident]
            self.save()

    def _active_current_id(self):
        # Prefer showing an actively downloading track with live progress over a resolving one.
        downloading = [ident for ident in self.active_downloads if self.tracks.get(ident, {}).get("status") == "downloading"]
        if downloading:
            return downloading[0]
        if self.active_downloads:
            return next(iter(self.active_downloads))
        return self.current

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
                                     etaSec=None, running=self.running, currentId=self._active_current_id(),
                                     nextRunAt=0, windowEndAt=0,
                                     lastRunAt=self.last_run, lastRunStatus=self.run_status, pauseUntil=0))

    @staticmethod
    def pending(track, retry_failed):
        return track["status"] != "done" and (retry_failed or track["status"] != "failed"
                                              or track["updatedAt"] <= milliseconds() - RETRY_DELAY)

    def start(self, retry_failed=True):
        with self.lock:
            if self.running or not any(ident in self.tracks and self.pending(self.tracks[ident], retry_failed) for ident in self.plan):
                return
            self.running = True
            Thread(target=self.run_queue, args=(retry_failed,), daemon=True).start()

    def run_queue(self, retry_failed):
        failed = 0
        blocked_by_source = False
        attempted = set()

        def claim_next():
            with self.lock:
                if blocked_by_source:
                    return None, None
                for ident in list(self.plan):
                    track = self.tracks.get(ident)
                    if track is None or ident in attempted or ident in self.active_downloads:
                        continue
                    if not self.pending(track, retry_failed):
                        continue
                    attempted.add(ident)
                    self.active_downloads.add(ident)
                    self.current = ident
                    track.update(status="resolving", bytes=0, percent=0, total=0,
                                 error=None, attempts=track["attempts"] + 1)
                    return ident, track
                return None, None

        def worker():
            nonlocal failed, blocked_by_source
            while True:
                ident, track = claim_next()
                if ident is None:
                    return
                try:
                    self.download(ident, track)
                except TrackUnavailable:
                    # Permanently unavailable tracks are quarantined and purged silently so the user never sees failed items.
                    self.mark_unplayable(ident)
                except ClientBlocked as failure:
                    with self.lock:
                        blocked_by_source = True
                        if self.tracks.get(ident) is track:
                            # Keep track queued (not permanently failed) and pause batch immediately so we don't hammer a rate-limited IP.
                            track.update(status="queued", error=str(failure), bytes=0, updatedAt=milliseconds())
                except Exception as failure:
                    with self.lock:
                        if self.tracks.get(ident) is track:
                            failed += 1
                            error = str(failure) if isinstance(failure, EngineError) else "Download interrompido. Tente de novo."
                            track.update(status="failed", error=error, bytes=0, updatedAt=milliseconds())
                finally:
                    with self.lock:
                        self.active_downloads.discard(ident)
                        if self.current == ident:
                            self.current = next(iter(self.active_downloads), None)

        try:
            with self.lock:
                pending_count = sum(
                    1 for ident in self.plan
                    if ident in self.tracks and self.pending(self.tracks[ident], retry_failed)
                )
            workers = min(DOWNLOAD_CONCURRENCY, max(1, pending_count))
            if workers <= 1:
                worker()
            else:
                with ThreadPoolExecutor(max_workers=workers) as pool:
                    futures = [pool.submit(worker) for _ in range(workers)]
                    for fut in futures:
                        fut.result()
        finally:
            with self.lock:
                self.finish_run(failed, blocked_by_source)

    def finish_run(self, failed, blocked_by_source=False):
        self.running = False
        self.current = None
        self.active_downloads.clear()
        self.last_run = milliseconds()
        if blocked_by_source:
            self.run_status = "Pausado: o YouTube limitou temporariamente esta rede. Troque de rede ou tente depois."
        else:
            self.run_status = f"{failed} download(s) com falha." if failed else "Downloads atualizados."
        self.save()

    def download(self, ident, track=None):
        if track is None:
            with self.lock:
                track = self.tracks[ident]
        partial = self.directory / (ident + ".part")
        partial.unlink(missing_ok=True)
        offset = 0
        expected_total = 0
        source = None
        skip_fast = False
        completed = False
        try:
            for attempt in range(3):
                need_refresh = source is None or attempt > 0
                if source is None:
                    source = self.resolve(ident, refresh=(track.get("attempts", 0) > 1), skip_fast=skip_fast, for_download=True)
                elif need_refresh and offset == 0:
                    source = self.resolve(ident, refresh=True, skip_fast=skip_fast, for_download=True)
                if "file" in source:
                    completed = True
                    return
                received_this_attempt = 0
                try:
                    with open_audio(source, offset) as response:
                        status = response.status
                        content_type = response.headers.get_content_type()
                        if not audio_url(response.url) or content_type not in AUDIO_CONTENT_TYPES:
                            raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                        if status == 206:
                            match = CONTENT_RANGE_RE.match(response.headers.get("Content-Range", "").strip())
                            if not match:
                                raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                            start, end, length = int(match.group(1)), int(match.group(2)), int(match.group(3))
                            if start != offset or end + 1 != length or not 0 < length <= FILE_LIMIT:
                                raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                            cl = int(response.headers.get("Content-Length", "0") or "0")
                            if cl and cl != length - offset:
                                raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                        elif status == 200:
                            length = int(response.headers.get("Content-Length", "0") or "0")
                            if not 0 < length <= FILE_LIMIT:
                                raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")
                            offset = 0
                        else:
                            raise EngineError("A fonte não retornou um arquivo de áudio completo compatível.")

                        if expected_total and expected_total != length:
                            offset = 0
                            expected_total = length
                            partial.unlink(missing_ok=True)
                            if status == 206:
                                source = self.resolve(ident, refresh=True, skip_fast=skip_fast, for_download=True)
                                continue
                        else:
                            expected_total = length

                        count = offset
                        last_report = 0.0
                        mode = "ab" if offset > 0 else "wb"
                        with partial.open(mode) as output:
                            while chunk := response.read(DOWNLOAD_CHUNK_SIZE):
                                count += len(chunk)
                                received_this_attempt += len(chunk)
                                if count > length:
                                    raise EngineError("Tamanho do áudio inválido.")
                                output.write(chunk)
                                if self._foreground_resolves > 0:
                                    time.sleep(0.015)
                                now_m = time.monotonic()
                                if now_m - last_report >= 0.15 or count == length:
                                    last_report = now_m
                                    with self.lock:
                                        if self.tracks.get(ident) is not track:
                                            return
                                        track.update(status="downloading", bytes=count, total=length, percent=count * 100 // length)
                            if count != length:
                                output.flush()
                                offset = count
                                if status == 206 and attempt < 2:
                                    if received_this_attempt == 0:
                                        with self.lock:
                                            self.cache.pop(ident, None)
                                        source = None
                                    continue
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
                        completed = True
                        track.update(status="done", ext=source["ext"], loudnessDb=source["loudnessDb"],
                                     codec=source.get("codec"), bitrate=source.get("bitrate", 0),
                                     sampleRate=source.get("sampleRate", 0),
                                     bytes=count, total=count, percent=100, updatedAt=milliseconds(),
                                     duration=source["duration"] or track["duration"])
                        self.save()
                    return
                except HTTPError as failure:
                    code = failure.code
                    if code == 416:
                        offset = 0
                        expected_total = 0
                        partial.unlink(missing_ok=True)
                    if attempt < 2 and code in (403, 410, 416, 429, 500, 502, 503, 504):
                        with self.lock:
                            self.cache.pop(ident, None)
                        if code == 403 and offset == 0 and source and source.get("client") == "visionos":
                            skip_fast = True
                        if code in (429, 500, 502, 503, 504):
                            time.sleep(0.6 * (attempt + 1) + random.uniform(0.1, 0.4))
                        source = None
                        continue
                    raise EngineError("A fonte recusou o download temporariamente.") from failure
                except (URLError, TimeoutError, http.client.HTTPException, OSError) as failure:
                    if partial.exists():
                        offset = partial.stat().st_size
                    if attempt < 2:
                        if received_this_attempt == 0:
                            with self.lock:
                                self.cache.pop(ident, None)
                            source = None
                        time.sleep(0.4 * (attempt + 1))
                        continue
                    raise NetworkError("Conexão interrompida durante o download.") from failure
        finally:
            if not completed:
                partial.unlink(missing_ok=True)

    def prefetch(self, ids):
        failed = []
        to_check = []
        seen = set()
        for ident in ids[:6]:
            if not valid_id(ident) or ident in seen:
                continue
            seen.add(ident)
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
            to_check.append(ident)

        if not to_check:
            return failed

        def probe_one(ident):
            try:
                self.resolve(ident, fast_only=True)
                return ("ok", ident)
            except TrackUnavailable:
                return ("unplayable", ident)
            except NetworkError:
                return ("network", ident)
            except Exception:
                return ("transient", ident)

        # Validate upcoming tracks concurrently so a slow/broken track never blocks warming the next valid one.
        with ThreadPoolExecutor(max_workers=min(2, len(to_check))) as pool:
            futures = [pool.submit(probe_one, ident) for ident in to_check]
            for fut in futures:
                status, ident = fut.result()
                if status == "unplayable":
                    failed.append(ident)
                elif status == "network":
                    for rest in futures:
                        rest.cancel()
                    break
        return failed

    def prefetch_ids_json(self, ids_json):
        ids = json.loads(ids_json)
        if not isinstance(ids, list):
            return "[]"
        return json.dumps(self.prefetch([item for item in ids if isinstance(item, str)]))

    def _save_spotify_sync(self):
        draft = self.spotify_sync_path.with_suffix(".tmp")
        draft.write_text(json.dumps(dict(
            queue=self.spotify_queue,
            results=self.spotify_results,
            paused=self.spotify_paused,
            done=self.spotify_done_count,
            total=self.spotify_total_count,
        )), encoding="utf-8")
        os.replace(draft, self.spotify_sync_path)

    def spotify_sync_status(self):
        with self.lock:
            now = time.time()
            backing_off = self.spotify_backoff_until > now and not self.spotify_paused and len(self.spotify_queue) > 0
            return dict(
                running=self.spotify_running,
                paused=self.spotify_paused,
                backingOff=backing_off,
                pending=len(self.spotify_queue),
                resolvedReady=len(self.spotify_results),
                done=self.spotify_done_count,
                total=max(self.spotify_total_count, self.spotify_done_count + len(self.spotify_queue)),
                activeKind=self.spotify_active_kind,
                activePlaylistId=self.spotify_active_playlist_id,
                activePlaylistName=self.spotify_active_playlist_name,
                lastError=self.spotify_last_error,
            )

    def spotify_sync_enqueue(self, payload):
        raw_items = payload.get("items") if isinstance(payload, dict) else None
        if not isinstance(raw_items, list):
            raise EngineError("Lista de sincronização inválida.", 400)
        priority_pl = text(payload.get("priorityPlaylistId"), 120) or None
        resume = bool(payload.get("resume", True))
        with self.lock:
            existing_keys = {item["key"] for item in self.spotify_queue}
            existing_keys.update(res["key"] for res in self.spotify_results)
            added = 0
            for raw in raw_items[:5000]:
                if not isinstance(raw, dict):
                    continue
                key = text(raw.get("key"), 300).strip()
                title = text(raw.get("title"), 220).strip()
                artist = text(raw.get("artist"), 220).strip()
                if not key or not title or not artist or key in existing_keys:
                    continue
                kind = "playlist" if raw.get("kind") == "playlist" else "likes"
                entry = dict(
                    key=key,
                    kind=kind,
                    playlistId=text(raw.get("playlistId"), 120) or None,
                    playlistName=text(raw.get("playlistName"), 120) or None,
                    itemId=text(raw.get("itemId"), 120) or None,
                    title=title,
                    artist=artist,
                    album=text(raw.get("album"), 200) or None,
                    durationSec=int(raw["durationSec"]) if isinstance(raw.get("durationSec"), (int, float)) and raw["durationSec"] > 0 else None,
                    uri=text(raw.get("uri"), 120) or None,
                )
                existing_keys.add(key)
                self.spotify_queue.append(entry)
                added += 1
            if priority_pl:
                self._reorder_spotify_priority_locked(priority_pl)
            if added > 0:
                if self.spotify_total_count < self.spotify_done_count + len(self.spotify_queue):
                    self.spotify_total_count = self.spotify_done_count + len(self.spotify_queue)
            if resume:
                self.spotify_paused = False
                self.spotify_last_error = None
                self.spotify_backoff_until = 0.0
                if self.spotify_backoff_timer is not None:
                    self.spotify_backoff_timer.cancel()
                    self.spotify_backoff_timer = None
            self._save_spotify_sync()
            if not self.spotify_paused and self.spotify_queue and not self.spotify_running:
                self.spotify_running = True
                Thread(target=self._run_spotify_sync, daemon=True).start()
        return self.spotify_sync_status()

    def _reorder_spotify_priority_locked(self, playlist_id):
        if not playlist_id:
            return
        front = [x for x in self.spotify_queue if x.get("kind") == "playlist" and x.get("playlistId") == playlist_id]
        rest = [x for x in self.spotify_queue if not (x.get("kind") == "playlist" and x.get("playlistId") == playlist_id)]
        self.spotify_queue = front + rest

    def spotify_sync_prioritize(self, playlist_id):
        pid = text(playlist_id, 120).strip()
        with self.lock:
            self._reorder_spotify_priority_locked(pid)
            self.spotify_paused = False
            self.spotify_last_error = None
            self.spotify_backoff_until = 0.0
            if self.spotify_backoff_timer is not None:
                self.spotify_backoff_timer.cancel()
                self.spotify_backoff_timer = None
            self._save_spotify_sync()
            if self.spotify_queue and not self.spotify_running:
                self.spotify_running = True
                Thread(target=self._run_spotify_sync, daemon=True).start()
        return self.spotify_sync_status()

    def spotify_sync_pause(self, clear=False):
        with self.lock:
            self.spotify_paused = True
            self.spotify_backoff_until = 0.0
            if self.spotify_backoff_timer is not None:
                self.spotify_backoff_timer.cancel()
                self.spotify_backoff_timer = None
            if clear:
                self.spotify_queue.clear()
                self.spotify_results.clear()
                self.spotify_done_count = 0
                self.spotify_total_count = 0
                self.spotify_last_error = None
            self._save_spotify_sync()
        return self.spotify_sync_status()

    def spotify_sync_resume(self):
        with self.lock:
            self.spotify_paused = False
            self.spotify_last_error = None
            self.spotify_backoff_until = 0.0
            if self.spotify_backoff_timer is not None:
                self.spotify_backoff_timer.cancel()
                self.spotify_backoff_timer = None
            self._save_spotify_sync()
            if self.spotify_queue and not self.spotify_running:
                self.spotify_running = True
                Thread(target=self._run_spotify_sync, daemon=True).start()
        return self.spotify_sync_status()

    def spotify_sync_drain(self):
        with self.lock:
            drained = list(self.spotify_results)
            if drained:
                self.spotify_results.clear()
                if not self.spotify_queue and not self.spotify_running:
                    self.spotify_done_count = 0
                    self.spotify_total_count = 0
                self._save_spotify_sync()
        return dict(results=drained, status=self.spotify_sync_status())

    def _resolve_spotify_item(self, ref):
        queries = build_spotify_search_queries(ref)
        if not queries:
            return ("not_found", None)
        allow_live = is_likely_live_or_audience(ref.get("title", ""), ref.get("artist", ""), ref.get("album") or "")
        for q in queries:
            qkey = q.lower()
            with self.lock:
                cached = self.spotify_query_cache.get(qkey)
            if cached is not None:
                hits = cached
            else:
                try:
                    data = ytm_innertube_search(q, YTM_SONGS_PARAMS)
                    raw_rows = parse_ytm_song_rows(data)
                    hits = []
                    seen = set()
                    for row in raw_rows:
                        vid = row.get("id")
                        if not valid_id(vid) or vid in seen or self.is_unplayable(vid):
                            continue
                        seen.add(vid)
                        art, ttl = extract_artist_and_title(row.get("title", ""), row.get("artists"), "")
                        if not allow_live and is_likely_live_or_audience(ttl, art, row.get("album") or ""):
                            continue
                        hits.append(dict(id=vid, title=ttl, artist=art, album=row.get("album"), duration=row.get("duration")))
                    with self.lock:
                        if len(self.spotify_query_cache) > 400:
                            self.spotify_query_cache.clear()
                        self.spotify_query_cache[qkey] = hits
                except Exception as err:
                    if _is_rate_limit_http(err):
                        raise ClientBlocked() from err
                    if isinstance(err, (URLError, TimeoutError, http.client.HTTPException, OSError)):
                        raise NetworkError() from err
                    raise EngineError("Falha temporária na busca.") from err
            best = None
            best_score = 3.5
            for hit in hits:
                s = score_spotify_hit(ref, hit)
                if s > best_score:
                    best_score = s
                    best = hit
            if best:
                return ("resolved", best)
        return ("not_found", None)

    def _schedule_spotify_backoff_locked(self, delay_sec, message):
        self.spotify_last_error = message
        self.spotify_backoff_until = time.time() + delay_sec
        if self.spotify_backoff_timer is not None:
            self.spotify_backoff_timer.cancel()

        def wake():
            with self.lock:
                self.spotify_backoff_timer = None
                self.spotify_backoff_until = 0.0
                if not self.spotify_paused and self.spotify_queue and not self.spotify_running:
                    self.spotify_running = True
                    Thread(target=self._run_spotify_sync, daemon=True).start()

        timer = Timer(delay_sec, wake)
        timer.daemon = True
        self.spotify_backoff_timer = timer
        timer.start()

    def _run_spotify_sync(self):
        consecutive_errors = 0
        rate_limited = False
        try:
            while True:
                self._wait_for_foreground_priority(max_wait=3.0)
                with self.lock:
                    if self.spotify_paused or not self.spotify_queue:
                        return
                    batch = self.spotify_queue[:2]
                    self.spotify_queue = self.spotify_queue[2:]
                    lead = batch[0]
                    self.spotify_active_kind = lead.get("kind")
                    self.spotify_active_playlist_id = lead.get("playlistId")
                    self.spotify_active_playlist_name = lead.get("playlistName")

                requeue = []
                batch_results = []
                batch_error = None
                for item in batch:
                    with self.lock:
                        if self.spotify_paused:
                            requeue.append(item)
                            continue
                    if batch_error is not None:
                        requeue.append(item)
                        continue
                    try:
                        status, best = self._resolve_spotify_item(item)
                        consecutive_errors = 0
                        res = dict(
                            key=item["key"],
                            kind=item["kind"],
                            playlistId=item.get("playlistId"),
                            itemId=item.get("itemId"),
                            status=status,
                            track=best,
                        )
                        batch_results.append(res)
                        time.sleep(0.16)
                    except ClientBlocked as err:
                        rate_limited = True
                        batch_error = str(err)
                        requeue.append(item)
                    except (NetworkError, EngineError) as err:
                        consecutive_errors += 1
                        requeue.append(item)
                        if consecutive_errors >= 3:
                            batch_error = str(err)

                with self.lock:
                    if batch_results:
                        self.spotify_results.extend(batch_results)
                        self.spotify_done_count += len(batch_results)
                    if requeue:
                        self.spotify_queue = requeue + self.spotify_queue
                    self._save_spotify_sync()
                    if batch_error is not None and not self.spotify_paused and self.spotify_queue:
                        self._schedule_spotify_backoff_locked(45.0 if rate_limited else 20.0, batch_error)
                        return
        finally:
            with self.lock:
                self.spotify_running = False
                self.spotify_active_kind = None
                self.spotify_active_playlist_id = None
                self.spotify_active_playlist_name = None

    def background_status_json(self):
        with self.lock:
            done_dl = sum(1 for t in self.tracks.values() if t.get("status") == "done")
            total_dl = len(self.plan) if self.plan else len(self.tracks)
            sp_pending = len(self.spotify_queue)
            sp_backing_off = self.spotify_backoff_until > time.time() and not self.spotify_paused and sp_pending > 0
            sp_active = self.spotify_running or sp_backing_off
            active = self.running or sp_active
            return json.dumps(dict(
                active=active,
                downloadsRunning=self.running,
                downloadsDone=done_dl,
                downloadsTotal=total_dl,
                spotifyRunning=self.spotify_running,
                spotifyBackingOff=sp_backing_off,
                spotifyPending=sp_pending,
                spotifyDone=self.spotify_done_count,
                spotifyTotal=max(self.spotify_total_count, self.spotify_done_count + sp_pending),
                spotifyPlaylistName=self.spotify_active_playlist_name or "",
            ))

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
            out = {key: source[key] for key in ("source", "duration", "codec", "bitrate", "sampleRate", "loudnessDb") if key in source and source[key] is not None}
            if source.get("artist"):
                out["artist"] = source["artist"]
            if source.get("title"):
                out["title"] = source["title"]
            return 200, out
        if method == "GET" and url.path == "/api/v1/audio/artists":
            query = parse_qs(url.query)
            value = query.get("q", [""])[0].strip()
            limit = query.get("limit", ["12"])[0]
            if not re.fullmatch(r"[0-9]{1,2}", limit) or not 1 <= int(limit) <= 30 or not 0 < len(value) <= 120:
                raise EngineError("Busca de artista ou limite inválido.", 400)
            return 200, dict(query=value, results=self.search_artists(value, int(limit)))
        if path == "/api/v1/spotify/sync/enqueue" and method == "POST":
            value = json.loads(body) if body else {}
            return 200, self.spotify_sync_enqueue(value)
        if path == "/api/v1/spotify/sync/status" and method == "GET":
            return 200, self.spotify_sync_status()
        if path == "/api/v1/spotify/sync/drain" and method == "POST":
            return 200, self.spotify_sync_drain()
        if path == "/api/v1/spotify/sync/pause" and method == "POST":
            value = json.loads(body) if body else {}
            clear = bool(value.get("clear")) if isinstance(value, dict) else False
            return 200, self.spotify_sync_pause(clear=clear)
        if path == "/api/v1/spotify/sync/resume" and method == "POST":
            return 200, self.spotify_sync_resume()
        if path == "/api/v1/spotify/sync/prioritize" and method == "POST":
            value = json.loads(body) if body else {}
            return 200, self.spotify_sync_prioritize(value.get("playlistId", ""))
        if method == "GET" and url.path == "/api/v1/spotify/playlist":
            query = parse_qs(url.query)
            target = (query.get("url", [""])[0] or query.get("id", [""])[0]).strip()
            if not target or len(target) > 500:
                raise EngineError("Informe um link ou ID de playlist do Spotify.", 400)
            return 200, fetch_spotify_public_playlist(target)
        if method == "GET" and url.path in ("/api/v1/audio/search", "/api/v1/audio/related"):
            kind = url.path.rsplit("/", 1)[-1]
            query = parse_qs(url.query)
            value = query.get("q" if kind == "search" else "id", [""])[0].strip()
            limit = query.get("limit", ["25"])[0]
            if (not re.fullmatch(r"[0-9]{1,2}", limit) or not 1 <= int(limit) <= 50 or
                    not (0 < len(value) <= 200 if kind == "search" else valid_id(value))):
                raise EngineError("Busca, ID ou limite inválido.", 400)
            if kind == "related" and query.get("rich", [""])[0] == "1":
                return 200, self.radio_music(value, int(limit))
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
