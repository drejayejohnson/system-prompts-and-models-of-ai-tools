# IndigoPro Resolver Service

A small yt-dlp microservice that makes TikTok, Instagram Reels, and
caption-less YouTube videos work in IndigoPro. The main app stays on Vercel;
this runs on Railway (or any Docker host) because yt-dlp needs a real runtime.

How it works: the app sends a video URL here → yt-dlp downloads the audio →
the audio is uploaded to AssemblyAI → the AssemblyAI upload URL goes back to
the app, which runs the transcription.

## Deploy on Railway

1. Go to [railway.com/new](https://railway.com/new) and choose **Deploy from GitHub repo**
2. Select this repository (`indigopro`)
3. In the service settings, set **Root Directory** to `resolver-service`
   (Railway detects the Dockerfile automatically)
4. Under **Variables**, add:
   - `ASSEMBLYAI_API_KEY` — same key you use in Vercel
   - `RESOLVER_TOKEN` — a random string you make up (for example the output of
     `openssl rand -hex 32`). The service refuses every request until this is set.
5. Under **Settings → Networking**, click **Generate Domain**. When it asks for
   a port, enter the one in the deploy log line `Uvicorn running on
   http://0.0.0.0:<port>` (Railway usually picks 8080).

## Connect it to the Vercel app

In Vercel → Settings → Environment Variables, add:

| Variable | Value |
|---|---|
| `RESOLVER_SERVICE_URL` | the Railway domain from step 5, including `https://` |
| `RESOLVER_SERVICE_TOKEN` | the same value as `RESOLVER_TOKEN` |

Redeploy the Vercel app.

## Check that it is healthy

Open `https://<your-domain>/health`. Every field should look like this:

```json
{
  "ok": true,
  "assemblyai_configured": true,
  "token_configured": true,
  "yt_dlp_version": "2026.12.12",
  "js_runtime": "node",
  "pot_provider_up": true,
  "cookies_loaded": 14
}
```

| Field | If it is wrong |
|---|---|
| `assemblyai_configured: false` | `ASSEMBLYAI_API_KEY` is missing on the service |
| `token_configured: false` | `RESOLVER_TOKEN` is missing; all requests are refused |
| `js_runtime: null` | The image was not built from this Dockerfile; YouTube will fail |
| `pot_provider_up: false` | The token provider crashed; look for `[pot-provider]` lines in the deploy logs |
| `cookies_loaded: 0` | No cookies set, or they could not be parsed (see below) |

## YouTube cookies

YouTube often refuses datacenter IPs with "Sign in to confirm you're not a
bot". Cookies from a logged-in browser fix that.

1. Open a private/incognito window and log in to youtube.com
2. With the "Get cookies.txt LOCALLY" extension, export cookies for
   **youtube.com only** (not "Export All", which is too large to paste)
3. Close the private window without logging out, so the session is not rotated
4. On Railway, set `YTDLP_COOKIES` to the contents of the exported file

If the dashboard mangles the file, base64-encode it and set
`YTDLP_COOKIES_B64` instead (`base64 -w0 cookies.txt`).

These cookies are a login to that Google account. Use a spare account, and
keep them only in the service's variables.

## Optional settings

| Variable | Default | Purpose |
|---|---|---|
| `MAX_DURATION_SECONDS` | `10800` | Longest video accepted (3 hours) |
| `MAX_FILESIZE_MB` | `500` | Largest audio file accepted |
| `MAX_CONCURRENT_DOWNLOADS` | `2` | Downloads allowed at once |
| `YTDLP_AUTO_UPDATE` | `1` | Update yt-dlp each time the service starts |

## Staying current

Sites change often and only a recent yt-dlp keeps working. The service
updates yt-dlp every time it starts, so when downloads begin failing,
**restart the service** in Railway before anything else.

The PO-token provider version is pinned in two places that must match:
`BGUTIL_VERSION` in the Dockerfile and `bgutil-ytdlp-pot-provider` in
`requirements.txt`.

## Tests

```bash
pip install pytest fastapi httpx
pytest
```

## Cost

Railway's Hobby plan is $5/month including usage credit; this service idles
near zero and only spins CPU while a video downloads.
