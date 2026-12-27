"""Bounded JSON-lines protocol; stdout contains protocol only, never diagnostics."""
import contextlib
import json
import os
import re
import sys
import yt_dlp


class Quiet:
    def debug(self, *_): pass
    def warning(self, *_): pass
    def error(self, *_): pass


PERMANENT_RE = re.compile(
    r"video unavailable|private video|this video is not available|removed by the uploader|"
    r"account associated with this video has been terminated|copyright|members-only|"
    r"join this channel|requires payment|not available in your country|blocked it in your country|"
    r"video has been removed|premieres in|live event will begin|live stream recording is not available"
)
BLOCKED_RE = re.compile(r"403|429|not a bot|po token")
FORMAT_RE = re.compile(r"requested format|no video formats|unsupported client|signature|challenge|sabr|nsig|age-restricted|confirm your age")


def classify_error(error):
    raw = str(error).lower()
    if 'live_not_supported' in raw:
        return 'live_not_supported'
    if PERMANENT_RE.search(raw):
        return 'track_unavailable'
    if BLOCKED_RE.search(raw):
        return 'source_blocked'
    if FORMAT_RE.search(raw):
        return 'format_unavailable'
    return 'extractor_outdated'


output = sys.stdout
with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
    base_options = {
        'quiet': True, 'no_warnings': True, 'logger': Quiet(),
        'skip_download': True, 'noplaylist': True,
        'format': 'bestaudio[ext=m4a][protocol=https]/bestaudio[ext=webm][protocol=https]/bestaudio[protocol=https]/bestaudio',
        'js_runtimes': {'node': {'path': os.environ.get('STORMUSIC_NODE')}},
        'socket_timeout': 15,
    }
    clients = {}

    def get_client(mode):
        if mode not in clients:
            params = dict(base_options)
            if mode == 'fast':
                params.update(
                    format='bestaudio[ext=m4a][protocol=https]/bestaudio[ext=webm][protocol=https]',
                    extractor_args={'youtube': {
                        'player_client': ['visionos'], 'skip': ['dash', 'hls'], 'player_skip': ['initial_data'],
                    }},
                )
            elif mode == 'android_vr':
                params.update(extractor_args={'youtube': {'player_client': ['android_vr'], 'skip': ['dash', 'hls']}})
            elif mode == 'tv':
                params.update(extractor_args={'youtube': {'player_client': ['tv'], 'skip': ['dash', 'hls']}})
            clients[mode] = yt_dlp.YoutubeDL(params)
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
            modes = ['fast'] if fast else ['default', 'android_vr', 'tv']
            info = None
            last_code = 'extractor_outdated'
            for mode in modes:
                try:
                    info = get_client(mode).extract_info('https://www.youtube.com/watch?v=' + video, download=False)
                    if info.get('is_live') or info.get('live_status') in ('is_live', 'is_upcoming'):
                        raise ValueError('live_not_supported')
                    if info.get('url'):
                        break
                    last_code = 'format_unavailable'
                    info = None
                except Exception as attempt_error:
                    last_code = classify_error(attempt_error)
                    if last_code in ('live_not_supported', 'track_unavailable'):
                        break
            if not info or not info.get('url'):
                result = {'id': request_id, 'error': last_code}
            else:
                result = {'id': request_id, 'result': {k: info.get(k) for k in
                          ('url', 'duration', 'ext', 'abr', 'http_headers', 'format_id')}}
        except Exception as error:
            result = {'id': request_id, 'error': classify_error(error)}
        output.write(json.dumps(result) + '\n')
        output.flush()
