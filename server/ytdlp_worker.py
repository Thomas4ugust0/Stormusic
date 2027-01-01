"""Bounded JSON-lines protocol; stdout contains protocol only, never diagnostics."""
import contextlib
import json
import os
import re
import sys
import time
import unicodedata
import yt_dlp


class Quiet:
    def debug(self, *_): pass
    def warning(self, *_): pass
    def error(self, *_): pass


PERMANENT_RE = re.compile(
    r"video unavailable|video is unavailable|this video isn't available|private video|"
    r"this video is not available|this video is private|this video has been removed|"
    r"video is no longer available|removed by the uploader|uploader has not made this video available|"
    r"account associated with this video has been terminated|copyright|members-only|"
    r"join this channel|requires payment|not available in your country|blocked it in your country|"
    r"video has been removed|premieres in|live event will begin|live stream recording is not available|"
    r"upcoming live event"
)
BLOCKED_RE = re.compile(r"403|429|not a bot|po token")
FORMAT_RE = re.compile(r"requested format|no video formats|unsupported client|signature|challenge|sabr|nsig|age-restricted|confirm your age")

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
    'ao vivo', 'dvd ao vivo', 'show ao vivo', 'gravacao ao vivo', 'live performance',
    'live concert', 'live version', 'live session', 'live recording', 'en vivo', 'en directo',
    'mtv unplugged', 'acustico mtv', 'tiny desk', 'tiny desk concert', 'fancam', 'fan cam',
    'bootleg', 'plateia', 'com plateia', 'crowd singing', 'audience singing', 'pocket show',
}
CHAPTER_AUDIENCE_RE = re.compile(
    r"(?:^|[^a-z0-9])(aplausos|applause|plateia|crowd|cheering|fala|discurso|speech|talking|"
    r"interview|entrevista|ministracao|oracao|palestra|encore|banter|audience)(?:$|[^a-z0-9])"
)
BRACKETED_QUALIFIER_RE = re.compile(r"\(([^)]+)\)|\[([^\]]+)\]|\{([^}]+)\}")
TRAILING_QUALIFIER_RE = re.compile(r"\s(?:[-–—|/:])\s(.+)$")


def normalize_text(value):
    if not isinstance(value, str) or not value:
        return ''
    return ''.join(
        ch for ch in unicodedata.normalize('NFD', value)
        if unicodedata.category(ch) != 'Mn'
    ).lower()


def is_likely_live_or_audience(title='', artist='', album=''):
    norm_title = normalize_text(title)
    norm_artist = normalize_text(artist)
    norm_album = normalize_text(album)
    if norm_title and AUDIENCE_EXPLICIT_RE.search(norm_title):
        return True
    if norm_artist and CHANNEL_AUDIENCE_RE.search(norm_artist):
        return True
    if norm_album and (AUDIENCE_EXPLICIT_RE.search(norm_album) or ALBUM_AUDIENCE_RE.search(norm_album) or ALBUM_LIVE_RE.search(norm_album)):
        return True
    if norm_title:
        for m in BRACKETED_QUALIFIER_RE.finditer(norm_title):
            q = m.group(1) or m.group(2) or m.group(3) or ''
            if q and QUALIFIER_AUDIENCE_RE.search(q):
                return True
        without_brackets = BRACKETED_QUALIFIER_RE.sub(' ', norm_title)
        trailing = TRAILING_QUALIFIER_RE.search(without_brackets)
        if trailing and QUALIFIER_AUDIENCE_RE.search(trailing.group(1)):
            return True
    return False


def is_audience_info(info):
    if not isinstance(info, dict):
        return False
    if info.get('is_live') or info.get('was_live') or info.get('live_status') in ('is_live', 'is_upcoming', 'was_live', 'post_live'):
        return True
    title = info.get('title') or ''
    channel = info.get('channel') or info.get('uploader') or ''
    album = info.get('album') or ''
    if is_likely_live_or_audience(title, channel, album):
        return True
    description = info.get('description')
    if isinstance(description, str) and description:
        if description.startswith('Provided to YouTube by '):
            blocks = [part.strip() for part in re.split(r'\r?\n\s*\r?\n', description) if part.strip()]
            if len(blocks) >= 3 and not re.match(r'^(?:℗|©|released on:|auto-generated)', blocks[2], re.I):
                if is_likely_live_or_audience('', '', blocks[2]):
                    return True
        if DESCRIPTION_LIVE_RE.search(normalize_text(description[:1800])):
            return True
    tags = info.get('tags')
    if isinstance(tags, list):
        for raw_tag in tags:
            if isinstance(raw_tag, str) and normalize_text(raw_tag).strip() in LIVE_TAGS:
                return True
    chapters = info.get('chapters')
    if isinstance(chapters, list):
        for chapter in chapters:
            chapter_title = chapter.get('title') if isinstance(chapter, dict) else ''
            if isinstance(chapter_title, str) and chapter_title and CHAPTER_AUDIENCE_RE.search(normalize_text(chapter_title)):
                return True
    return False


def classify_error(error):
    raw = str(error).lower()
    if 'audience_not_supported' in raw:
        return 'audience_not_supported'
    if 'live_not_supported' in raw:
        return 'live_not_supported'
    if PERMANENT_RE.search(raw):
        return 'track_unavailable'
    if BLOCKED_RE.search(raw):
        return 'source_blocked'
    if FORMAT_RE.search(raw):
        return 'format_unavailable'
    return 'extractor_outdated'


def source_loudness(value):
    return value if type(value) in (int, float) and -60 <= value <= 40 else None


def apply_source_loudness(video_id, responses, formats):
    levels = {}
    default = None
    for response in responses:
        if (response.get('videoDetails') or {}).get('videoId') != video_id:
            continue
        config = (response.get('playerConfig') or {}).get('audioConfig') or {}
        if default is None:
            default = source_loudness(config.get('loudnessDb'))
        for audio in (response.get('streamingData') or {}).get('adaptiveFormats') or ():
            level = source_loudness(audio.get('loudnessDb'))
            if level is not None:
                language = (audio.get('audioTrack') or {}).get('id', '').partition('.')[0]
                key = (str(audio.get('itag')), language, bool(audio.get('isDrc')))
                levels.setdefault(key, level)
    for fmt in formats:
        if fmt.get('vcodec') != 'none':
            continue
        drc = 'DRC' in (fmt.get('format_note') or '')
        language = fmt.get('language') or ''
        original = not language or (fmt.get('language_preference') or 0) > 0
        key = (fmt.get('format_id', '').partition('-')[0], language, drc)
        level = levels.get(key, default if original and not drc else None)
        if level is not None:
            fmt['stormusic_loudness_db'] = level


def attach_loudness_extractor(client):
    try:
        from yt_dlp.extractor.youtube import YoutubeIE as BaseYoutubeIE
        if not hasattr(client, 'add_info_extractor'):
            return
        class YoutubeIE(BaseYoutubeIE):
            def _list_formats(self, video_id, microformats, video_details, player_responses, player_url, duration=None):
                result = super()._list_formats(video_id, microformats, video_details, player_responses, player_url, duration)
                apply_source_loudness(video_id, player_responses, result[2])
                return result
        client.add_info_extractor(YoutubeIE())
    except Exception:
        pass


FAST_AUDIO_FORMAT = (
    'bestaudio[protocol=https][acodec^=opus][format_id!*=drc][format_note!*=DRC]/'
    'bestaudio[protocol=https][ext=webm][format_id!*=drc][format_note!*=DRC]/'
    'bestaudio[protocol=https][ext=m4a][format_id!*=drc][format_note!*=DRC]/'
    'bestaudio[protocol=https][ext~="^(webm|m4a)$"]'
)
FULL_AUDIO_FORMAT = FAST_AUDIO_FORMAT + '/bestaudio[protocol=https]/bestaudio'

output = sys.stdout
with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
    base_options = {
        'quiet': True, 'no_warnings': True, 'logger': Quiet(),
        'skip_download': True, 'noplaylist': True,
        'format': FULL_AUDIO_FORMAT,
        'js_runtimes': {'node': {'path': os.environ.get('STORMUSIC_NODE')}},
        'socket_timeout': 6,
        'retries': 0,
        'extractor_retries': 0,
    }
    clients = {}

    def get_client(mode):
        if mode not in clients:
            params = dict(base_options)
            if mode == 'fast':
                params.update(
                    format=FAST_AUDIO_FORMAT,
                    extractor_args={'youtube': {
                        'player_client': ['visionos'], 'skip': ['dash', 'hls'], 'player_skip': ['initial_data'],
                    }},
                )
            elif mode == 'android_vr':
                params.update(extractor_args={'youtube': {
                    'player_client': ['android_vr'], 'skip': ['dash', 'hls'], 'player_skip': ['initial_data'],
                }})
            elif mode == 'tv':
                params.update(extractor_args={'youtube': {
                    'player_client': ['tv'], 'skip': ['dash', 'hls'], 'player_skip': ['initial_data'],
                }})
            client = yt_dlp.YoutubeDL(params)
            attach_loudness_extractor(client)
            clients[mode] = client
        return clients[mode]

    for line in sys.stdin:
        request_id = None
        try:
            if len(line) > 512:
                raise ValueError('invalid_input')
            request = json.loads(line)
            request_id = request.get('id')
            video = request.get('video', '')
            if not isinstance(request_id, int) or not isinstance(video, str) or not re.fullmatch(r'[A-Za-z0-9_-]{11}', video):
                raise ValueError('invalid_input')
            fast = request.get('fast') is True
            # Try fast visionos first; on fallback go straight to full default extractor before legacy clients.
            modes = ['fast'] if fast else ['default', 'android_vr', 'tv']
            deadline = time.monotonic() + (5.5 if fast else 12.0)
            info = None
            last_code = 'extractor_outdated'
            for idx, mode in enumerate(modes):
                if idx > 0 and time.monotonic() >= deadline:
                    break
                try:
                    info = get_client(mode).extract_info('https://www.youtube.com/watch?v=' + video, download=False)
                    if info.get('is_live') or info.get('was_live') or info.get('live_status') in ('is_live', 'is_upcoming', 'was_live', 'post_live'):
                        raise ValueError('live_not_supported')
                    if is_audience_info(info):
                        raise ValueError('audience_not_supported')
                    if info.get('url'):
                        break
                    last_code = 'format_unavailable'
                    info = None
                except Exception as attempt_error:
                    info = None
                    last_code = classify_error(attempt_error)
                    if last_code in ('live_not_supported', 'audience_not_supported', 'track_unavailable'):
                        break
            if not info or not info.get('url'):
                result = {'id': request_id, 'error': last_code}
            else:
                payload = {k: info.get(k) for k in
                           ('url', 'duration', 'ext', 'abr', 'tbr', 'acodec', 'asr', 'http_headers', 'format_id')}
                loudness = source_loudness(info.get('stormusic_loudness_db'))
                if loudness is not None:
                    payload['loudness_db'] = loudness
                result = {'id': request_id, 'result': payload}
        except Exception as error:
            result = {'id': request_id, 'error': classify_error(error)}
        output.write(json.dumps(result) + '\n')
        output.flush()
