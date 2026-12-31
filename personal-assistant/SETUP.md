# Personal Assistant: setup

A voice and chat assistant for running your business: Gmail, Google Calendar and GoHighLevel, on the web (installable on your phone) and as a Mac app.

- **Voice** uses OpenAI Realtime over WebRTC.
- **Chat, summaries and drafting** use Claude.
- Both use the same set of tools (`src/lib/tools.ts`).
- **Nothing is sent without you.** When the assistant prepares an email, or a calendar event that invites other people, it appears on screen as a card and only goes out when you press the button.

## 1. Keys you need

Copy `.env.example` to `.env.local` and fill it in.

| Variable | Where it comes from |
| --- | --- |
| `ALLOWED_EMAILS` | The Google account(s) allowed to sign in, comma-separated. Required in production. |
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud Console → APIs & Services → Credentials → OAuth client (Web application). Enable the Gmail API and Google Calendar API. Add the redirect URI `<your address>/api/auth/callback/google` (for local use: `http://localhost:3000/api/auth/callback/google`). |
| `OPENAI_API_KEY` | platform.openai.com |
| `ANTHROPIC_API_KEY` | console.anthropic.com |
| `GHL_API_KEY` | GoHighLevel → the sub-account → Settings → Private Integrations. Scopes: contacts read/write, opportunities read/write. |
| `GHL_LOCATION_ID` | The ID of that same sub-account (it is in the sub-account's URL). |
| `ASSISTANT_OWNER_NAME` | Your name, used in the assistant's instructions. |

While your Google OAuth app is in "Testing" mode, add your own account as a test user, and note that Google expires its sign-in after 7 days until the app is published.

## 2. Run it locally

```bash
npm install
npm run dev
```

Open http://localhost:3000 and sign in with an allowed Google account.

## 3. Put it online

Deploy to any host that runs Next.js (Vercel is the simplest). Set the same environment variables there, and add the deployed address's redirect URI to the Google OAuth client. The microphone only works over HTTPS, which any such host provides.

On your phone, open the address and choose **Add to Home Screen** to install it.

## 4. Mac app

The Mac app is a thin shell that opens your deployed address, so web and Mac are always the same version.

```bash
echo '{ "appUrl": "https://your-address.example.com" }' > electron/config.json
npm run electron          # try it
npm run electron:build    # build the .app (run this on a Mac)
```

It lives in the menu bar and opens with **Cmd+Shift+A**. Google sign-in happens inside the window. If Google ever refuses that, use Safari → File → **Add to Dock** on your deployed address instead; it gives you the same app without the shell.

For local development: `npm run electron:dev`.

## How it is put together

| Path | What it does |
| --- | --- |
| `src/middleware.ts` | Requires sign-in for every page and API route |
| `src/lib/auth.ts` | Google sign-in, email allowlist, access-token refresh |
| `src/lib/tools.ts` | The tools both assistants can use, and the approval rule |
| `src/lib/prompts.ts` | Instructions for voice and chat, including the current date and time zone |
| `src/app/api/chat` | Claude with tools, streamed to the chat screen |
| `src/app/api/realtime/session` + `src/hooks/useVoice.ts` | Voice session and WebRTC call |
| `src/app/api/tools` | Runs a tool for the voice assistant |
| `src/lib/gmail.ts`, `gcal.ts`, `ghl.ts` | Gmail, Calendar and GoHighLevel clients |
| `electron/` | Mac shell |

Chat history is kept in the browser you are using. It does not sync between devices.
