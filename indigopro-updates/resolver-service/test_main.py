# Run with: pip install pytest fastapi httpx && pytest
#
# A fake yt-dlp on PATH stands in for the real one, so these tests cover
# everything the service does around it without touching the network.

import importlib
import json
import os
import stat
import sys

import pytest
from fastapi.testclient import TestClient

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

FAKE_YT_DLP = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if args == ["--version"]:
    print("fake-1.0"); sys.exit(0)
with open(os.environ["FAKE_LOG"], "a") as f:
    f.write(json.dumps(args) + "\\n")
plan = os.environ.get("FAKE_PLAN", "ok").split(",")
calls = sum(1 for _ in open(os.environ["FAKE_LOG"]))
step = plan[min(calls, len(plan)) - 1]
if step == "bot":
    print("WARNING: noise", file=sys.stderr)
    print("ERROR: [youtube] x: Sign in to confirm you're not a bot.", file=sys.stderr)
    sys.exit(1)
if step == "skip":
    sys.exit(0)
out = args[args.index("-o") + 1].replace("%(ext)s", "m4a")
with open(out, "wb") as f:
    f.write(b"audio-bytes" * 1000)
print(json.dumps({"title": "A Title"}))
"""

COOKIE_LINE = ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\tabc def"


@pytest.fixture
def service(tmp_path, monkeypatch):
    def build(**env):
        bindir = tmp_path / "bin"
        bindir.mkdir(exist_ok=True)
        fake = bindir / "yt-dlp"
        fake.write_text(FAKE_YT_DLP)
        fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
        log = tmp_path / "calls.log"
        log.write_text("")
        monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")
        monkeypatch.setenv("FAKE_LOG", str(log))
        defaults = {"ASSEMBLYAI_API_KEY": "aai-key", "RESOLVER_TOKEN": "secret"}
        for key in ("YTDLP_COOKIES", "YTDLP_COOKIES_B64", "FAKE_PLAN"):
            monkeypatch.delenv(key, raising=False)
        for key, value in {**defaults, **env}.items():
            monkeypatch.setenv(key, value)

        import main
        importlib.reload(main)

        uploads = []

        class Response:
            status_code = 200

            def json(self):
                return {"upload_url": "https://cdn.assemblyai.com/upload/1"}

        def fake_post(url, headers, content, timeout):
            uploads.append({"url": url, "headers": headers, "size": sum(len(c) for c in content)})
            return Response()

        monkeypatch.setattr(main.httpx, "post", fake_post)

        def calls():
            return [json.loads(line) for line in log.read_text().splitlines()]

        return main, TestClient(main.app), calls, uploads

    return build


AUTH = {"Authorization": "Bearer secret"}
YT = "https://www.youtube.com/watch?v=akyGET38rdg"


def test_rejects_missing_and_wrong_token(service):
    _, client, calls, _ = service()
    assert client.post("/resolve", json={"url": YT}).status_code == 401
    wrong = client.post("/resolve", json={"url": YT}, headers={"Authorization": "Bearer nope"})
    assert wrong.status_code == 401
    assert calls() == []


def test_refuses_to_run_without_a_configured_token(service):
    _, client, calls, _ = service(RESOLVER_TOKEN="")
    res = client.post("/resolve", json={"url": YT}, headers={"Authorization": "Bearer "})
    assert res.status_code == 503
    assert calls() == []


@pytest.mark.parametrize("url", [
    "--exec=touch /tmp/pwned",
    "file:///etc/passwd",
    "http://169.254.169.254/latest/meta-data/",
    "https://example.com/video",
    "https://youtube.com.evil.example/watch?v=x",
    "https://notyoutube.com/watch?v=x",
])
def test_rejects_urls_outside_the_allowlist(service, url):
    _, client, calls, _ = service()
    res = client.post("/resolve", json={"url": url}, headers=AUTH)
    assert res.status_code == 400
    assert calls() == []


@pytest.mark.parametrize("url", [
    YT,
    "https://youtu.be/akyGET38rdg?si=abc",
    "https://m.youtube.com/watch?v=akyGET38rdg",
    "https://www.tiktok.com/@a/video/1",
    "https://vm.tiktok.com/abc/",
    "https://www.instagram.com/reel/abc/",
])
def test_resolves_supported_links(service, url):
    _, client, calls, uploads = service()
    res = client.post("/resolve", json={"url": url}, headers=AUTH)
    assert res.status_code == 200, res.text
    assert res.json() == {"uploadUrl": "https://cdn.assemblyai.com/upload/1", "title": "A Title"}
    assert uploads[0]["size"] == len(b"audio-bytes") * 1000
    assert uploads[0]["headers"]["authorization"] == "aai-key"
    args = calls()[0]
    assert args[-2:] == ["--", url]


def test_youtube_retries_then_succeeds(service):
    _, client, calls, _ = service(FAKE_PLAN="bot,ok")
    res = client.post("/resolve", json={"url": YT}, headers=AUTH)
    assert res.status_code == 200, res.text
    assert len(calls()) == 2
    assert "--extractor-args" in calls()[1]


def test_youtube_bot_wall_reports_the_cookie_fix(service):
    _, client, calls, uploads = service(FAKE_PLAN="bot")
    res = client.post("/resolve", json={"url": YT}, headers=AUTH)
    assert res.status_code == 422
    assert "YTDLP_COOKIES" in res.json()["detail"]
    assert len(calls()) == 2
    assert uploads == []


def test_non_youtube_sites_get_a_single_attempt(service):
    _, client, calls, _ = service(FAKE_PLAN="bot")
    res = client.post("/resolve", json={"url": "https://www.instagram.com/reel/abc/"}, headers=AUTH)
    assert res.status_code == 422
    assert len(calls()) == 1


def test_filtered_video_is_explained(service):
    _, client, _, uploads = service(FAKE_PLAN="skip")
    res = client.post("/resolve", json={"url": YT}, headers=AUTH)
    assert res.status_code == 422
    assert "live stream" in res.json()["detail"]
    assert uploads == []


def test_cookies_are_used_then_dropped_on_retry(service):
    main, client, calls, _ = service(YTDLP_COOKIES=COOKIE_LINE, FAKE_PLAN="bot,ok")
    assert main.COOKIE_COUNT == 1
    res = client.post("/resolve", json={"url": YT}, headers=AUTH)
    assert res.status_code == 200, res.text
    first, second = calls()
    assert "--cookies" in first
    assert "--cookies" not in second


def test_cookies_with_tabs_turned_into_spaces_are_repaired(service):
    mangled = "# Netscape HTTP Cookie File\n" + COOKIE_LINE.replace("\t", "  ") + "\nnot a cookie line\n"
    main, _, _, _ = service(YTDLP_COOKIES=mangled)
    assert main.COOKIE_COUNT == 1
    written = open(main.COOKIES_MASTER).read().splitlines()
    assert written[0] == "# Netscape HTTP Cookie File"
    assert written[1] == COOKIE_LINE


def test_base64_cookies_are_accepted(service):
    import base64
    encoded = base64.b64encode((COOKIE_LINE + "\n").encode()).decode()
    main, _, _, _ = service(YTDLP_COOKIES_B64=encoded)
    assert main.COOKIE_COUNT == 1


def test_health_reports_setup_without_secrets(service):
    _, client, _, _ = service(YTDLP_COOKIES=COOKIE_LINE)
    body = client.get("/health").json()
    assert body["ok"] is True
    assert body["assemblyai_configured"] is True
    assert body["token_configured"] is True
    assert body["cookies_loaded"] == 1
    assert body["yt_dlp_version"] == "fake-1.0"
    assert "secret" not in json.dumps(body) and "aai-key" not in json.dumps(body)
