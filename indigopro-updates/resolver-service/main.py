# yt-dlp resolver microservice for IndigoPro.
#
# POST /resolve { url } -> downloads the audio with yt-dlp, uploads it to
# AssemblyAI, and returns { uploadUrl, title }. The Next.js app then runs
# the transcription against that upload URL.
#
# Runs anywhere Docker runs (Railway, Fly.io, a VPS). Not Vercel: yt-dlp
# needs a real runtime with Python and a JavaScript engine.

import base64
import hmac
import json
import logging
import os
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Iterator, Optional
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("resolver")

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


ASSEMBLYAI_API_KEY = os.environ.get("ASSEMBLYAI_API_KEY", "").strip()
RESOLVER_TOKEN = os.environ.get("RESOLVER_TOKEN", "").strip()

# The Next.js app gives up after 280 s, so finish (or fail) before that.
TOTAL_BUDGET_SECONDS = _int_env("RESOLVER_BUDGET_SECONDS", 240)
MAX_DURATION_SECONDS = _int_env("MAX_DURATION_SECONDS", 3 * 60 * 60)
MAX_FILESIZE_MB = _int_env("MAX_FILESIZE_MB", 500)
MAX_CONCURRENT = _int_env("MAX_CONCURRENT_DOWNLOADS", 2)

# Only these sites are ever handed to yt-dlp. Without the allowlist the
# service would fetch any URL a caller names, including internal addresses.
ALLOWED_SITES = ("youtube.com", "youtu.be", "tiktok.com", "instagram.com")

POT_PROVIDER_URL = "http://127.0.0.1:4416"
COOKIES_MASTER = "/tmp/yt-dlp-cookies.txt"
NETSCAPE_HEADER = "# Netscape HTTP Cookie File"

_download_slots = threading.BoundedSemaphore(MAX_CONCURRENT)


def _load_cookies() -> int:
    """Writes the configured cookies to disk and returns how many were loaded.

    Accepts YTDLP_COOKIES (the cookies.txt text) or YTDLP_COOKIES_B64 (the
    same file base64-encoded, which survives dashboards that mangle tabs).
    Lines whose tabs were turned into spaces on the way in are repaired.
    """
    raw = os.environ.get("YTDLP_COOKIES", "")
    encoded = os.environ.get("YTDLP_COOKIES_B64", "").strip()
    if encoded:
        try:
            raw = base64.b64decode(encoded).decode("utf-8", "replace")
        except ValueError:
            log.error("YTDLP_COOKIES_B64 is not valid base64; ignoring it")
    if not raw.strip():
        return 0

    lines = [NETSCAPE_HEADER]
    count = 0
    for line in raw.replace("\r\n", "\n").replace("\\n", "\n").split("\n"):
        line = line.strip("\r\n")
        if not line.strip():
            continue
        is_http_only = line.startswith("#HttpOnly_")
        if line.startswith("#") and not is_http_only:
            continue
        fields = line.split("\t")
        if len(fields) != 7:
            fields = line.split(None, 6)
        if len(fields) != 7:
            continue
        lines.append("\t".join(f.strip() for f in fields))
        count += 1

    if count == 0:
        log.error("Cookies were provided but none could be parsed (expected Netscape cookies.txt)")
        return 0
    with open(COOKIES_MASTER, "w") as f:
        f.write("\n".join(lines) + "\n")
    os.chmod(COOKIES_MASTER, 0o600)
    return count


COOKIE_COUNT = _load_cookies()


class ResolveRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


def _site_for(url: str) -> str:
    """Returns the allowlisted site a URL belongs to, or raises 400."""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        raise HTTPException(400, "That is not a valid URL")
    host = (parsed.hostname or "").lower().rstrip(".")
    if parsed.scheme not in ("http", "https") or not host:
        raise HTTPException(400, "Only http(s) links are supported")
    for site in ALLOWED_SITES:
        if host == site or host.endswith("." + site):
            return site
    raise HTTPException(400, "Only YouTube, TikTok and Instagram links are supported")


def _check_auth(authorization: Optional[str]) -> None:
    if not RESOLVER_TOKEN:
        raise HTTPException(503, "RESOLVER_TOKEN is not set on the resolver service")
    supplied = (authorization or "").encode()
    expected = f"Bearer {RESOLVER_TOKEN}".encode()
    if not hmac.compare_digest(supplied, expected):
        raise HTTPException(401, "Invalid or missing bearer token")


def _js_runtime() -> Optional[str]:
    for name in ("deno", "node"):
        if shutil.which(name):
            return name
    return None


def _pot_provider_up() -> bool:
    try:
        return httpx.get(f"{POT_PROVIDER_URL}/ping", timeout=2).status_code == 200
    except httpx.HTTPError:
        return False


def _yt_dlp_version() -> Optional[str]:
    try:
        out = subprocess.run(["yt-dlp", "--version"], capture_output=True, text=True, timeout=20)
        return out.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


@app.get("/health")
def health():
    return {
        "ok": True,
        "assemblyai_configured": bool(ASSEMBLYAI_API_KEY),
        "token_configured": bool(RESOLVER_TOKEN),
        "yt_dlp_version": _yt_dlp_version(),
        "js_runtime": _js_runtime(),
        "pot_provider_up": _pot_provider_up(),
        "cookies_loaded": COOKIE_COUNT,
    }


def _base_command(outtmpl: str) -> list:
    cmd = [
        "yt-dlp",
        "--ignore-config",
        "--no-playlist",
        "--no-progress",
        # Audio-only when the site offers it, else a file that has an audio
        # track. Never video-only: there would be nothing to transcribe.
        "-f", "ba/ba*",
        "--match-filter", f"!is_live & duration<=?{MAX_DURATION_SECONDS}",
        "--max-filesize", f"{MAX_FILESIZE_MB}M",
        "--socket-timeout", "20",
        "--retries", "3",
        "--print-json",
        "--no-simulate",
        "-o", outtmpl,
    ]
    # YouTube extraction needs a JavaScript engine, and yt-dlp only enables
    # deno by default. Without this, formats go missing or the request is
    # treated as a bot.
    if _js_runtime() == "node":
        cmd += ["--js-runtimes", "node"]
    return cmd


def _attempts(site: str, cookies_path: Optional[str]) -> list:
    """Ordered yt-dlp argument variants to try for a site."""
    with_cookies = ["--cookies", cookies_path] if cookies_path else []
    if site not in ("youtube.com", "youtu.be"):
        return [with_cookies]
    attempts = [with_cookies]
    if cookies_path:
        # Expired cookies make YouTube reject a request it would otherwise
        # serve, so a cookieless pass is worth one try.
        attempts.append([])
    attempts.append(["--extractor-args", "youtube:player_client=tv,mweb"])
    return attempts


def _error_from(stderr: str) -> str:
    errors = [line for line in stderr.splitlines() if line.startswith("ERROR:")]
    text = errors[-1] if errors else stderr.strip()
    return text[-400:] or "yt-dlp exited without an error message"


def _friendly(error: str) -> str:
    lowered = error.lower()
    if "sign in to confirm" in lowered or "please sign in" in lowered:
        return (
            "YouTube is asking this server to sign in. Refresh the YTDLP_COOKIES "
            "variable on the resolver service with a fresh youtube.com cookie export, "
            "then redeploy it."
        )
    if "requested format is not available" in lowered:
        return "YouTube did not offer a downloadable audio track for this video."
    if "private video" in lowered or "members-only" in lowered:
        return "This video is private or members-only."
    if "video unavailable" in lowered:
        return "This video is unavailable."
    return f"yt-dlp failed: {error}"


def _download(url: str, site: str, workdir: str) -> dict:
    """Runs yt-dlp until an attempt succeeds. Returns {path, title}."""
    cookies_path = None
    if COOKIE_COUNT:
        # yt-dlp rewrites the cookie file when it exits, so each request
        # works on its own copy.
        cookies_path = os.path.join(workdir, "cookies.txt")
        shutil.copyfile(COOKIES_MASTER, cookies_path)

    media_dir = os.path.join(workdir, "media")
    os.makedirs(media_dir)
    outtmpl = os.path.join(media_dir, "media.%(ext)s")
    deadline = time.monotonic() + TOTAL_BUDGET_SECONDS
    first_error = None

    for extra in _attempts(site, cookies_path):
        remaining = deadline - time.monotonic()
        if remaining < 15:
            break
        try:
            proc = subprocess.run(
                _base_command(outtmpl) + extra + ["--", url],
                capture_output=True, text=True, timeout=remaining,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(422, "Downloading this video took too long; try a shorter one")

        files = [os.path.join(media_dir, f) for f in os.listdir(media_dir)
                 if not f.endswith((".part", ".ytdl"))]
        if proc.returncode == 0 and files:
            title = None
            for line in reversed(proc.stdout.splitlines()):
                if line.startswith("{"):
                    try:
                        title = json.loads(line).get("title")
                    except json.JSONDecodeError:
                        pass
                    break
            return {"path": max(files, key=os.path.getsize), "title": title}

        if proc.returncode == 0:
            # Exit 0 with no file means the match filter or size cap skipped it.
            raise HTTPException(
                422,
                "This video was skipped: it is a live stream still in progress, "
                f"longer than {MAX_DURATION_SECONDS // 60} minutes, or larger than {MAX_FILESIZE_MB} MB.",
            )

        error = _error_from(proc.stderr)
        log.warning("yt-dlp attempt %s failed: %s", extra or ["default"], error)
        first_error = first_error or error
        for leftover in os.listdir(media_dir):
            os.remove(os.path.join(media_dir, leftover))

    # The first attempt is the best-configured one, so its error is the
    # most useful to show.
    raise HTTPException(422, _friendly(first_error or "ran out of time before any attempt finished"))


def _file_chunks(path: str) -> Iterator[bytes]:
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            yield chunk


def _upload(path: str) -> str:
    try:
        res = httpx.post(
            "https://api.assemblyai.com/v2/upload",
            headers={
                "authorization": ASSEMBLYAI_API_KEY,
                "content-type": "application/octet-stream",
            },
            content=_file_chunks(path),
            timeout=httpx.Timeout(300, connect=20),
        )
    except httpx.HTTPError as err:
        raise HTTPException(502, f"AssemblyAI upload failed: {type(err).__name__}")
    if res.status_code == 401:
        raise HTTPException(502, "AssemblyAI rejected the API key set on the resolver service")
    if res.status_code >= 400:
        raise HTTPException(502, f"AssemblyAI upload failed: HTTP {res.status_code}")
    try:
        return res.json()["upload_url"]
    except (ValueError, KeyError):
        raise HTTPException(502, "AssemblyAI upload returned an unexpected response")


@app.post("/resolve")
def resolve(req: ResolveRequest, authorization: Optional[str] = Header(default=None)):
    _check_auth(authorization)
    if not ASSEMBLYAI_API_KEY:
        raise HTTPException(500, "ASSEMBLYAI_API_KEY is not set on the resolver service")
    url = req.url.strip()
    site = _site_for(url)

    if not _download_slots.acquire(timeout=20):
        raise HTTPException(503, "The resolver is busy with other videos; try again in a minute")
    try:
        with tempfile.TemporaryDirectory() as workdir:
            media = _download(url, site, workdir)
            upload_url = _upload(media["path"])
        return {"uploadUrl": upload_url, "title": media["title"] or url}
    finally:
        _download_slots.release()
