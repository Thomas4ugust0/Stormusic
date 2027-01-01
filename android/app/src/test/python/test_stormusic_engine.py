from concurrent.futures import ThreadPoolExecutor
from threading import Event
from email.message import Message
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from stormusic_engine import (
    ClientBlocked,
    Engine,
    EngineError,
    FormatUnavailable,
    NetworkError,
    TrackUnavailable,
    apply_source_loudness,
    extract_artist_and_title,
    is_audience_info,
    is_likely_live_or_audience,
    song_dedup_key,
)


FIRST = "offline0001"
SECOND = "offline0002"
URL = "https://audio.googlevideo.com/videoplayback"


class Response(BytesIO):
    status = 200
    url = URL

    def __init__(self, payload, length):
        super().__init__(payload)
        self.headers = Message()
        self.headers["Content-Length"] = str(length)
        self.headers["Content-Type"] = "audio/mp4"


class EngineTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.engine = Engine(self.path, "qjs")
        self.engine.last_run = 1
        ytm_patch = patch("stormusic_engine.ytm_innertube_search", side_effect=RuntimeError("offline-unit-test"))
        ytm_patch.start()
        self.addCleanup(ytm_patch.stop)

    def request(self, path, method="GET", body=None):
        return json.loads(self.engine.request_json(path, method, json.dumps(body)))

    def test_touch_and_player_share_resolution_and_deletion_wins(self):
        for deleted in (False, True):
            ident = SECOND if deleted else FIRST
            entered, proceed = Event(), Event()

            def extract(*args, **kwargs):
                entered.set()
                self.assertTrue(proceed.wait(5))
                return {"url": URL}

            with patch.object(self.engine, "extract", side_effect=extract) as calls, ThreadPoolExecutor(2) as pool:
                touch = pool.submit(self.engine.resolve, ident)
                self.assertTrue(entered.wait(5))
                pending = self.engine.resolving[ident]
                joined = Event()
                result = pending.result

                def wait_for_source():
                    joined.set()
                    return result(timeout=5)

                with patch.object(pending, "result", side_effect=wait_for_source):
                    play = pool.submit(self.engine.resolve, ident)
                    self.assertTrue(joined.wait(5))
                    if deleted:
                        self.engine.delete(ident)
                    proceed.set()
                    for request in (touch, play):
                        if deleted:
                            with self.assertRaisesRegex(EngineError, "removida"):
                                request.result(timeout=5)
                        else:
                            self.assertEqual(request.result(timeout=5)["url"], URL)
                calls.assert_called_once()
                self.assertNotIn(ident, self.engine.resolving)

    def test_fast_format_falls_back_and_refresh_uses_full_extraction(self):
        responses = [FormatUnavailable("missing"), {"url": URL}, {"url": URL + "?v=2"}, {"url": URL + "?v=3"}]
        with patch.object(self.engine, "extract", side_effect=responses) as extract:
            self.assertEqual(self.engine.resolve(FIRST)["url"], URL)
            self.assertEqual(self.engine.resolve(FIRST)["url"], URL)
            self.assertEqual(self.engine.resolve(FIRST, refresh=True)["url"], URL + "?v=2")
            self.assertEqual(self.engine.resolve(FIRST, refresh=True, skip_fast=True)["url"], URL + "?v=3")
        self.assertEqual(extract.call_count, 4)
        fast, fallback, refresh_fast, refresh_full = extract.call_args_list
        self.assertIn("visionos", fast.kwargs["extractor_args"]["youtube"]["player_client"])
        self.assertNotIn("extractor_args", fallback.kwargs)
        self.assertIn("visionos", refresh_fast.kwargs["extractor_args"]["youtube"]["player_client"])
        self.assertNotIn("extractor_args", refresh_full.kwargs)

    def test_download_ignores_partial_and_resolves_offline_after_restart(self):
        self.engine.put_plan({"tracks": [{"id": FIRST, "title": "Faixa"}]})
        with patch.object(self.engine, "extract", return_value={"url": URL, "duration": 10}):
            with patch("stormusic_engine.open_audio", return_value=Response(b"audio", 6)):
                with self.assertRaisesRegex(EngineError, "incompleto"):
                    self.engine.download(FIRST)
            self.assertFalse((self.path / (FIRST + ".m4a")).exists())
            self.assertFalse((self.path / (FIRST + ".part")).exists())
            with patch("stormusic_engine.open_audio", return_value=Response(b"audio", 5)):
                self.engine.download(FIRST)
        reloaded = Engine(self.path, "qjs")
        reloaded.start = lambda: self.fail("No downloads needed for a completed plan")
        reloaded.last_run = 10**15
        self.assertEqual(reloaded.snapshot()["summary"]["done"], 1)
        self.assertEqual(reloaded.resolve(FIRST)["file"], str(self.path / (FIRST + ".m4a")))

    def test_specific_master_level_wins_and_unknown_masters_use_pcm(self):
        response = {"videoDetails": {"videoId": FIRST}, "playerConfig": {"audioConfig": {"loudnessDb": 4}},
                    "streamingData": {"adaptiveFormats": [{"itag": 251, "loudnessDb": 0},
                                                          {"itag": 140, "loudnessDb": float("nan")}]}}
        formats = [{"vcodec": "none", "format_id": "251"}, {"vcodec": "none", "format_id": "140"},
                   {"vcodec": "none", "format_id": "140-drc", "format_note": "DRC"},
                   {"vcodec": "none", "format_id": "140", "language": "de", "language_preference": -1}]
        apply_source_loudness(SECOND, [response], formats)
        self.assertTrue(all("stormusic_loudness_db" not in fmt for fmt in formats))
        apply_source_loudness(FIRST, [response], formats)
        self.assertEqual([fmt.get("stormusic_loudness_db") for fmt in formats], [0, 4, None, None])

    def test_opus_download_preserves_loudness_offline_and_retires_webm(self):
        self.engine.put_plan({"tracks": [{"id": FIRST}]})
        response = Response(b"opus", 4)
        response.headers.replace_header("Content-Type", "audio/webm")
        with patch.object(self.engine, "extract", return_value={
            "url": URL, "ext": "webm", "acodec": "opus", "abr": 134.2, "asr": 48000, "stormusic_loudness_db": -5.2
        }) as extract_mock, patch("stormusic_engine.open_audio", return_value=response):
            self.engine.download(FIRST)
        fmt_arg = extract_mock.call_args.kwargs["format"]
        self.assertIn("acodec^=opus", fmt_arg)
        self.assertIn("format_id!*=drc", fmt_arg)
        engine = Engine(self.path, "qjs")
        with patch.object(engine, "extract", side_effect=AssertionError("offline")):
            source = engine.resolve(FIRST, local_only=True)
            self.assertEqual(Path(source["file"]).read_bytes(), b"opus")
            self.assertEqual(source["loudnessDb"], -5.2)
            self.assertEqual(source["codec"], "Opus")
            self.assertEqual(source["bitrate"], 134)
            self.assertEqual(source["sampleRate"], 48000)
            self.assertEqual(json.loads(engine.completed_downloads_json())[0]["id"], FIRST)
            engine.retire_download(FIRST, 1)
            self.assertFalse(Path(source["file"]).exists())

    def test_existing_complete_copies_are_kept_and_deletion_survives_restart(self):
        (self.path / (FIRST + ".m4a")).write_bytes(b"audio")
        (self.path / (SECOND + ".part")).write_bytes(b"partial")
        self.engine = Engine(self.path, "qjs")
        self.assertIn("file", self.engine.resolve(FIRST))
        self.assertFalse((self.path / (SECOND + ".part")).exists())
        self.assertEqual(self.request("/api/v1/library/" + FIRST, "DELETE")["status"], 204)
        reloaded = Engine(self.path, "qjs")
        self.assertIn(FIRST, reloaded.removed)
        self.assertFalse((self.path / (FIRST + ".m4a")).exists())
        self.assertEqual(reloaded.put_plan({"tracks": [{"id": FIRST}]})["accepted"], 0)

    def test_deleting_during_download_cannot_restore_the_file(self):
        self.engine.put_plan({"tracks": [{"id": FIRST}]})
        response = Response(b"audio", 5)
        original = response.read

        def remove_while_reading(size):
            self.engine.delete(FIRST)
            return original(size)

        response.read = remove_while_reading
        with patch.object(self.engine, "extract", return_value={"url": URL}), patch(
                "stormusic_engine.open_audio", return_value=response):
            self.engine.download(FIRST)
        self.assertNotIn(FIRST, self.engine.tracks)
        self.assertFalse((self.path / (FIRST + ".m4a")).exists())
        self.assertFalse((self.path / (FIRST + ".part")).exists())

    def test_car_library_lists_complete_downloads_without_starting_jobs(self):
        (self.path / (FIRST + ".m4a")).write_bytes(b"audio")
        self.engine = Engine(self.path, "qjs")
        self.engine.put_plan({"tracks": [{"id": FIRST, "title": "Faixa"}, {"id": SECOND}]})
        (self.path / (SECOND + ".part")).write_bytes(b"partial")
        self.engine.start = lambda: self.fail("Browsing must not start downloads")

        downloads = json.loads(self.engine.completed_downloads_json())
        self.assertEqual([(track["id"], track["title"]) for track in downloads], [(FIRST, "Faixa")])
        self.engine.delete(FIRST)
        self.assertEqual(json.loads(self.engine.completed_downloads_json()), [])

    def test_finished_download_is_retired_without_becoming_a_permanent_removal(self):
        for ident in (FIRST, SECOND):
            (self.path / (ident + ".m4a")).write_bytes(b"audio")
        engine = Engine(self.path, "qjs")
        plan = {"tracks": [{"id": FIRST}, {"id": SECOND}], "repeatDays": 2}
        now = 2_000_000_000_000
        with patch("stormusic_engine.milliseconds", return_value=now):
            engine.put_plan(plan)
            engine.retire_download(FIRST, now)
            reloaded = Engine(self.path, "qjs")
            self.assertEqual(reloaded.put_plan(plan), {"accepted": 1, "missing": 0})
            self.assertEqual([track["id"] for track in json.loads(reloaded.completed_downloads_json())], [SECOND])
            self.assertNotIn(FIRST, reloaded.removed)
            self.assertFalse((self.path / (FIRST + ".m4a")).exists())
            with patch.object(reloaded, "extract") as extract:
                with self.assertRaisesRegex(EngineError, "não baixada"):
                    reloaded.resolve(FIRST, local_only=True)
                extract.assert_not_called()

        with patch("stormusic_engine.milliseconds", return_value=now + 2 * 86400 * 1000):
            self.assertEqual(reloaded.put_plan(plan), {"accepted": 2, "missing": 1})

    def test_repeat_days_zero_disables_retired_filtering(self):
        for ident in (FIRST, SECOND):
            (self.path / (ident + ".m4a")).write_bytes(b"audio")
        engine = Engine(self.path, "qjs")
        now = 2_000_000_000_000
        with patch("stormusic_engine.milliseconds", return_value=now):
            engine.put_plan({"tracks": [{"id": FIRST}, {"id": SECOND}], "repeatDays": 2})
            engine.retire_download(FIRST, now)
            self.assertEqual(engine.put_plan({"tracks": [{"id": FIRST}, {"id": SECOND}], "repeatDays": 0}), {"accepted": 2, "missing": 1})

    def test_immediate_plan_refills_after_a_previous_run(self):
        self.engine.last_run = 2_000_000_000_000
        with patch("stormusic_engine.Thread") as worker:
            self.engine.put_plan({"immediate": True, "tracks": [{"id": FIRST}]})
            worker.return_value.start.assert_called_once_with()
        with patch.object(self.engine, "extract", return_value={"url": URL, "duration": 180}), patch(
                "stormusic_engine.open_audio", return_value=Response(b"audio", 5)):
            self.engine.run_queue(retry_failed=False)
        self.assertEqual(self.engine.snapshot()["summary"]["minutes"], 3)
        self.assertFalse(self.engine.snapshot()["summary"]["running"])

    def test_api_handles_search_validation_and_does_not_expose_media_urls(self):
        with patch.object(self.engine, "extract", return_value={"entries": [
            {"id": FIRST, "title": "Faixa", "channel": "Artista - Topic"},
            {"id": FIRST, "title": "Duplicada"},
            {"id": SECOND, "is_live": True},
        ]}):
            result = self.request("/api/v1/audio/search?q=Artista&limit=25")
        self.assertEqual([track["artist"] for track in result["body"]["results"]], ["Artista"])
        self.assertEqual(self.request("/api/v1/audio/related?id=x")["status"], 400)
        self.assertEqual(self.request("/api/resolve/invalid")["status"], 400)
        with patch.object(self.engine, "extract", return_value={"url": URL}):
            result = self.request("/api/resolve/" + FIRST)
        self.assertEqual(result["status"], 200)
        self.assertNotIn("url", result["body"])
        self.assertEqual(self.request("/api/admin/update-app", "POST")["status"], 404)

    def test_multi_client_fallback_recovers_and_quarantines_permanent_failures(self):
        # visionos client blocked -> default format missing -> android_vr succeeds before tv
        responses = [ClientBlocked("403"), FormatUnavailable("missing"), {"url": URL, "duration": 180}]
        with patch.object(self.engine, "extract", side_effect=responses) as extract:
            resolved = self.engine.resolve(FIRST)
            self.assertEqual(resolved["url"], URL)
        self.assertEqual(extract.call_count, 3)
        self.assertNotIn("extractor_args", extract.call_args_list[1].kwargs)
        self.assertEqual(extract.call_args_list[2].kwargs["extractor_args"]["youtube"]["player_client"], ["android_vr"])

        # Network errors never quarantine a track
        with patch.object(self.engine, "extract", side_effect=NetworkError("offline")):
            with self.assertRaises(NetworkError):
                self.engine.resolve(SECOND)
        self.assertFalse(self.engine.is_unplayable(SECOND))

        # Permanent failure quarantines across reloads and filters search/plan/downloads
        with patch.object(self.engine, "extract", side_effect=TrackUnavailable("private")):
            with self.assertRaises(TrackUnavailable):
                self.engine.resolve(SECOND)
        self.assertTrue(self.engine.is_unplayable(SECOND))
        reloaded = Engine(self.path, "qjs")
        self.assertTrue(reloaded.is_unplayable(SECOND))
        self.assertIn(SECOND, reloaded.snapshot()["unplayableIds"])
        self.assertEqual(reloaded.put_plan({"tracks": [{"id": FIRST}, {"id": SECOND}]})["accepted"], 1)
        with patch.object(reloaded, "extract", return_value={"entries": [
            {"id": SECOND, "title": "Broken", "channel": "Artist - Topic"},
            {"id": "deadvideo01", "title": "[Deleted video]", "channel": "Artist - Topic"},
            {"id": FIRST, "title": "Healthy", "channel": "Artist - Topic"},
        ]}):
            found = reloaded.search("search", "Artist", 10)
        self.assertEqual([item["id"] for item in found], [FIRST])

    def test_prefetch_and_download_purge_permanent_failures_silently(self):
        broken = "broken00001"
        self.engine.put_plan({"tracks": [{"id": broken, "title": "Broken"}, {"id": FIRST, "title": "Good"}]})

        def fake_extract(url, **kwargs):
            if broken in url:
                raise TrackUnavailable("removed")
            return {"url": URL, "duration": 180}

        with patch.object(self.engine, "extract", side_effect=fake_extract), patch(
                "stormusic_engine.open_audio", return_value=Response(b"audio", 5)):
            self.engine.run_queue(retry_failed=False)
        snap = self.engine.snapshot()
        self.assertEqual([t["id"] for t in snap["tracks"]], [FIRST])
        self.assertEqual(snap["summary"]["failed"], 0)
        self.assertIn(broken, snap["unplayableIds"])

        # Prefetch returns newly quarantined IDs without failing the HTTP call
        broken2 = "broken00002"
        with patch.object(self.engine, "extract", side_effect=lambda url, **kw: (_ for _ in ()).throw(TrackUnavailable("gone")) if broken2 in url else {"url": URL}):
            res = self.request("/api/v1/prefetch", "POST", {"ids": [broken2, FIRST]})
        self.assertEqual(res["status"], 200)
        self.assertEqual(res["body"]["unplayableIds"], [broken2])
        self.assertTrue(self.engine.is_unplayable(broken2))

    def test_audience_and_live_tracks_are_rejected_and_quarantined_immediately(self):
        # Search filters out live/crowd/DVD/album-live tracks and prefers Topic studio masters
        with patch.object(self.engine, "extract", return_value={"entries": [
            {"id": "live0000001", "title": "Evidências (Ao Vivo)", "channel": "Artista - Topic", "duration": 240},
            {"id": "live0000002", "title": "Cheia de Manias", "album": "DVD Ao Vivo no Morro", "channel": "Raça Negra - Topic", "duration": 220},
            {"id": "live0000003", "title": "Song Name", "channel": "KEXP", "duration": 210},
            {"id": "live0000004", "title": "Archived Stream", "was_live": True, "channel": "Band - Topic", "duration": 200},
            {"id": "vid00000001", "title": "O Show Tem Que Continuar", "channel": "Fundo de Quintal", "duration": 180},
            {"id": "top00000001", "title": "O Show Tem Que Continuar", "channel": "Fundo de Quintal - Topic", "duration": 180},
            {"id": "studio00001", "title": "Applause", "album": "ARTPOP", "channel": "Lady Gaga - Topic", "duration": 212},
            {"id": "studio00002", "title": "Live Forever", "album": "Definitely Maybe", "channel": "Oasis - Topic", "duration": 276},
        ]}):
            found = self.engine.search("search", "classics", 10)
        self.assertEqual([item["id"] for item in found], ["top00000001", "studio00001", "studio00002"])

        # Full-metadata inspection during resolve catches hidden live/DVD/crowd tracks on attempt #1 without fallback retries
        hidden_cases = [
            ("hiddenlive1", {"url": URL, "title": "Infiel", "was_live": True}),
            ("hiddenlive2", {"url": URL, "title": "Infiel", "description": "Provided to YouTube by Som Livre\n\nInfiel · Marília Mendonça\n\nRealidade (Ao Vivo em Manaus)\n\n℗ 2017"}),
            ("hiddenlive3", {"url": URL, "title": "Atrasadinha", "tags": ["sertanejo", "dvd ao vivo"]}),
            ("hiddenlive4", {"url": URL, "title": "Louvor", "chapters": [{"title": "Intro"}, {"title": "Ministração e Aplausos"}]}),
            ("hiddenlive5", {"url": URL, "title": "Clássico", "description": "Vídeo gravado ao vivo na Arena São Paulo em 2024."}),
        ]
        for ident, payload in hidden_cases:
            with patch.object(self.engine, "extract", return_value=payload) as extract:
                with self.assertRaises(TrackUnavailable):
                    self.engine.resolve(ident)
                self.assertEqual(extract.call_count, 1, f"{ident} should fail fast on first client")
            self.assertTrue(self.engine.is_unplayable(ident))

        # Studio tracks with safe mentions in description pass cleanly
        self.assertFalse(is_likely_live_or_audience("The Show Must Go On", "Queen", "Innuendo"))
        self.assertFalse(is_audience_info({"title": "Blinding Lights", "album": "After Hours", "description": "See us live on tour! Tickets at example.com"}))

    def test_resolve_budget_aborts_slow_fallback_cascade_quickly(self):
        # Simulate first strategy taking longer than the resolve budget: must stop immediately without trying remaining clients
        clock_values = iter([100.0, 120.0, 120.0])
        with patch("stormusic_engine.time.monotonic", side_effect=lambda: next(clock_values)), \
             patch.object(self.engine, "extract", side_effect=FormatUnavailable("slow")) as extract:
            with self.assertRaises(FormatUnavailable):
                self.engine.resolve("slowbudget1")
        self.assertEqual(extract.call_count, 1)
        self.assertFalse(self.engine.is_unplayable("slowbudget1"))

    def test_download_handles_http_206_and_resumes_after_partial_drop(self):
        self.engine.put_plan({"tracks": [{"id": FIRST, "title": "Espresso", "artist": "Sabrina Carpenter"}]})
        offsets = []

        class PartialResponse(BytesIO):
            url = URL
            status = 206

            def __init__(self, payload, start, total):
                super().__init__(payload)
                self.headers = Message()
                self.headers["Content-Range"] = f"bytes {start}-{total - 1}/{total}"
                self.headers["Content-Length"] = str(total - start)
                self.headers["Content-Type"] = "audio/webm"

        def fake_open(source, offset=0):
            offsets.append(offset)
            if offset == 0:
                return PartialResponse(b"hello", 0, 10)  # drops after 5 of 10 bytes
            return PartialResponse(b"world", offset, 10)  # resumes remaining 5 bytes

        with patch.object(self.engine, "extract", return_value={"url": URL, "ext": "webm", "duration": 175}), \
             patch("stormusic_engine.open_audio", side_effect=fake_open):
            self.engine.download(FIRST)
        self.assertEqual(offsets, [0, 5])
        self.assertEqual((self.path / (FIRST + ".webm")).read_bytes(), b"helloworld")
        self.assertFalse((self.path / (FIRST + ".part")).exists())

    def test_run_queue_downloads_multiple_tracks_concurrently(self):
        third = "offline0003"
        self.engine.put_plan({"tracks": [
            {"id": FIRST, "title": "Song One", "artist": "Artist A"},
            {"id": SECOND, "title": "Song Two", "artist": "Artist B"},
            {"id": third, "title": "Song Three", "artist": "Artist C"},
        ]})
        with patch.object(self.engine, "extract", return_value={"url": URL, "duration": 180}), \
             patch("stormusic_engine.open_audio", side_effect=lambda src, off=0: Response(b"audio", 5)):
            self.engine.run_queue(retry_failed=False)
        snap = self.engine.snapshot()
        self.assertEqual(snap["summary"]["done"], 3)
        self.assertEqual(snap["summary"]["failed"], 0)
        self.assertFalse(snap["summary"]["running"])

    def test_song_dedup_and_retire_block_artist_prefixed_official_videos(self):
        artist, title = extract_artist_and_title("Sabrina Carpenter - Espresso (Official Video)", None, "SabrinaCarpenterVEVO")
        self.assertEqual(artist, "SabrinaCarpenter")
        self.assertEqual(title, "Espresso (Official Video)")
        self.assertEqual(
            song_dedup_key("Espresso", "Sabrina Carpenter"),
            song_dedup_key("Sabrina Carpenter - Espresso (Official Video)", "SabrinaCarpenterVEVO"),
        )
        self.assertNotEqual(
            song_dedup_key("Sabrina Carpenter - Espresso (Official Video)", "Sabrina Carpenter"),
            song_dedup_key("Sabrina Carpenter - Taste (Official Video)", "Sabrina Carpenter"),
        )
        # Retiring one Espresso ytId prevents another Espresso ytId from entering the download plan
        (self.path / (FIRST + ".m4a")).write_bytes(b"audio")
        engine = Engine(self.path, "qjs")
        now = 2_000_000_000_000
        with patch("stormusic_engine.milliseconds", return_value=now):
            engine.put_plan({"tracks": [{"id": FIRST, "title": "Espresso", "artist": "Sabrina Carpenter"}], "repeatDays": 7})
            engine.retire_download(FIRST, now)
            res = engine.put_plan({"tracks": [
                {"id": SECOND, "title": "Sabrina Carpenter - Espresso (Official Video)", "artist": "Sabrina Carpenter"},
                {"id": "taste000001", "title": "Sabrina Carpenter - Taste (Official Video)", "artist": "Sabrina Carpenter"},
            ], "repeatDays": 7})
            self.assertEqual(res["accepted"], 1)
            self.assertEqual(engine.plan, ["taste000001"])

    def test_foreground_play_resolve_prioritizes_over_background_download(self):
        import threading
        import time

        started_fg = threading.Event()
        release_fg = threading.Event()
        order = []

        def fake_extract(url, **_opts):
            if FIRST in url:
                order.append("fg_start")
                started_fg.set()
                release_fg.wait(timeout=2.0)
                order.append("fg_end")
                return {"url": URL, "duration": 180}
            order.append("bg_start")
            return {"url": URL, "duration": 180}

        with patch.object(self.engine, "extract", side_effect=fake_extract):
            fg = threading.Thread(target=lambda: self.engine.resolve(FIRST, for_download=False))
            bg = threading.Thread(target=lambda: self.engine.resolve(SECOND, for_download=True))
            fg.start()
            self.assertTrue(started_fg.wait(timeout=1.0))
            bg.start()
            time.sleep(0.08)
            # Background download must wait while foreground playback is resolving.
            self.assertEqual(order, ["fg_start"])
            release_fg.set()
            fg.join(timeout=2.0)
            bg.join(timeout=2.0)
        self.assertEqual(order, ["fg_start", "fg_end", "bg_start"])

    def test_rate_limit_fails_fast_and_never_quarantines_valid_tracks(self):
        from urllib.error import HTTPError

        # FormatUnavailable across all clients must NOT quarantine the track for 7 days
        with patch.object(self.engine, "extract", side_effect=FormatUnavailable("missing")):
            with self.assertRaises(FormatUnavailable):
                self.engine.resolve(FIRST)
        self.assertFalse(self.engine.is_unplayable(FIRST))

        # Repeated ClientBlocked stops early after 2 clients and never quarantines
        with patch.object(self.engine, "extract", side_effect=ClientBlocked("403")) as extract:
            with self.assertRaises(ClientBlocked):
                self.engine.resolve(SECOND)
        self.assertEqual(extract.call_count, 2)
        self.assertFalse(self.engine.is_unplayable(SECOND))

        # Search fails fast on HTTP 403 without falling back to slow yt-dlp searches
        err_403 = HTTPError("https://music.youtube.com/youtubei/v1/search", 403, "Forbidden", {}, BytesIO(b""))
        with patch("stormusic_engine.ytm_innertube_search", side_effect=err_403), \
             patch.object(self.engine, "extract") as extract:
            with self.assertRaises(ClientBlocked):
                self.engine.search("search", "Sabrina Carpenter", 10)
        err_403.close()
        self.assertEqual(extract.call_count, 0)

        # Download batch pauses gracefully on ClientBlocked keeping tracks queued (not failed)
        self.engine.put_plan({"tracks": [
            {"id": FIRST, "title": "Song One", "artist": "Artist A"},
            {"id": SECOND, "title": "Song Two", "artist": "Artist B"},
        ]})
        with patch.object(self.engine, "extract", side_effect=ClientBlocked("403")):
            self.engine.run_queue(retry_failed=False)
        snap = self.engine.snapshot()
        self.assertEqual(snap["summary"]["failed"], 0)
        self.assertEqual(sum(1 for t in snap["tracks"] if t["status"] == "queued"), 2)
        self.assertIn("limitou temporariamente", snap["summary"]["lastRunStatus"] or "")

    def test_native_spotify_sync_runs_persists_and_reports_background_status(self):
        import time

        def fake_ytm_search(query, _params):
            if "Espresso" in query:
                return {"contents": {"tabbedSearchResultsRenderer": {"tabs": [{"tabRenderer": {"content": {"sectionListRenderer": {"contents": [{"musicShelfRenderer": {"contents": [{"musicResponsiveListItemRenderer": {
                    "playlistItemData": {"videoId": FIRST},
                    "flexColumns": [
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Espresso"}]}}},
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Sabrina Carpenter"}, {"text": " • "}, {"text": "3:00"}]}}},
                    ],
                }}]}}]}}}}]}}}
            return {}

        with patch("stormusic_engine.ytm_innertube_search", side_effect=fake_ytm_search):
            res = self.request("/api/v1/spotify/sync/enqueue", "POST", {
                "items": [
                    {"key": "pl:p1:i1", "kind": "playlist", "playlistId": "p1", "playlistName": "Pop", "itemId": "i1", "title": "Espresso", "artist": "Sabrina Carpenter", "durationSec": 180},
                    {"key": "lk:missing", "kind": "likes", "title": "Unknown Ghost Track", "artist": "Nobody"},
                ],
                "priorityPlaylistId": "p1",
                "resume": True,
            })
            self.assertEqual(res["status"], 200)
            deadline = time.time() + 5.0
            while time.time() < deadline:
                st = self.request("/api/v1/spotify/sync/status")["body"]
                if not st["running"] and st["pending"] == 0 and st["resolvedReady"] == 2:
                    break
                time.sleep(0.05)

        # Persisted across Engine restart before frontend drains
        reloaded = Engine(self.path, "qjs")
        drained = json.loads(reloaded.request_json("/api/v1/spotify/sync/drain", "POST", "{}"))
        self.assertEqual(drained["status"], 200)
        by_key = {item["key"]: item for item in drained["body"]["results"]}
        self.assertEqual(by_key["pl:p1:i1"]["status"], "resolved")
        self.assertEqual(by_key["pl:p1:i1"]["track"]["id"], FIRST)
        self.assertEqual(by_key["lk:missing"]["status"], "not_found")
        bg = json.loads(reloaded.background_status_json())
        self.assertFalse(bg["active"])

        # Pause with clear=True drops queued items cleanly
        reloaded.spotify_sync_pause(clear=False)
        reloaded.spotify_sync_enqueue({"items": [{"key": "lk:x", "kind": "likes", "title": "A", "artist": "B"}], "resume": False})
        self.assertEqual(reloaded.spotify_sync_status()["pending"], 1)
        cleared = json.loads(reloaded.request_json("/api/v1/spotify/sync/pause", "POST", json.dumps({"clear": True})))
        self.assertEqual(cleared["status"], 200)
        self.assertEqual(cleared["body"]["pending"], 0)
