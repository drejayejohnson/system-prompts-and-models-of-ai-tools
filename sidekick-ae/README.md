# Sidekick AE

AI assistant editor for interview footage: upload A-roll, transcribe it, ask for
a story edit in chat, and export a frame-accurate timeline to Final Cut Pro
(FCPXML) and EDL.

This directory currently holds the **schema and reliability foundation**, the
**media processor** (ingest, constant-rate conversion, transcription) and the
**chat route** that turns a conversation into rough cuts. Export and UI are not
built yet (see Status).

## Layout

| Path | What it is |
| --- | --- |
| `apps/web` | Next.js app: API routes, Prisma schema and migrations, tests |
| `apps/processor` | Python media processor: job runner, FFmpeg layer, webhook signer. See its README |
| `docker-compose.yml` | Local Postgres, Redis and MinIO |

## Run it

```bash
docker compose up -d            # Postgres, Redis, MinIO
cp .env.example apps/web/.env   # then fill in AUTH_SECRET etc.
pnpm install
pnpm --filter web db:migrate
pnpm dev
```

Tests need a second database (`sidekickae_test`) on the same Postgres:

```bash
pnpm test        # applies migrations to the test database, then runs Vitest
pnpm typecheck
```

## How the pieces fit

- **Frames are canonical.** Clips store `fpsNum/fpsDen` and `durationFrames`;
  rough-cut segments store `[sourceStartFrame, sourceEndFrame)`. Seconds are
  display values only.
- **Postgres owns job state.** Next.js inserts a `ProcessingJob` and pings the
  processor; the processor claims it, heartbeats, and writes the result. A
  webhook only says "job X changed" and Next.js re-reads the row.
- **Concurrency limits are database constraints**, not application checks:
  partial unique indexes allow one active rough-cut generation per project, one
  active job per clip and type, and one active export per rough cut and format.
  They are hand-written in the init migration.
- **Webhooks are Ed25519-signed** by the processor. The signed string and
  headers are defined in `apps/web/src/lib/webhook.ts` and mirrored in
  `apps/processor/sidekick_processor/webhook_signing.py`.
- **Job payloads** (`inputJson` / `outputJson` per job type, plus the media
  safety limits the processor must enforce) are defined in
  `apps/web/src/lib/contracts.ts`.
- **Stale jobs** are failed by `POST /api/jobs/reconcile` once `now > staleAfter`.
  The same call rolls up finished jobs whose webhook never arrived. Call it
  from a cron, every minute or so, with `RECONCILE_TOKEN`.

## Chat and rough cuts

`POST /api/projects/:id/chat` with `{"message": "..."}` sends one message to
the assistant and answers when the reply is ready (`201`): the assistant's
message and, if it made one, the new rough cut, which becomes the project's
active cut. `GET` on the same path returns the conversation.

- The model (Claude, `ROUGHCUT_MODEL`, default `claude-opus-5-6`) sees the
  project's transcribed A-roll as numbered segments and answers in a fixed JSON
  format: a reply, and optionally a cut as runs of segments. It never handles
  frames or ids. `apps/web/src/lib/chat.ts` turns its choices into frame ranges
  from the stored transcript and validates them before saving.
- Cuts are at transcript-segment boundaries (roughly sentences), not inside a
  segment.
- A follow-up message gets the conversation so far and the current cut, and
  produces a new version; earlier versions are kept.
- A cut that does not match the footage is sent back to the model once for
  correction; if it is still wrong, the request fails and nothing is saved.
- Each turn is a `GENERATE_ROUGHCUT` job run inside the request, so a project
  has one turn in flight at a time (`409` otherwise) and a turn that outlives
  its 5-minute deadline saves nothing.
- Token use is recorded per turn as a `CLAUDE_ROUGHCUT` usage event, including
  failed turns.

Credentials for local development: `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`.
A deployed server needs `ANTHROPIC_API_KEY`. The default model requires 30-day
data retention on the Anthropic account; an account with zero data retention
should set `ROUGHCUT_MODEL=claude-opus-5-5`.

## Status

Built and tested:

- Prisma schema and migration
- Auth (credentials, optional Google), project CRUD with soft delete
- Upload sessions, upload completion, transcription and export queuing
- Job lifecycle, reconciliation, idempotency keys, webhook verification
- Rough-cut validation and versioned saving
- Usage events with cost snapshots
- FFmpeg layer: probe with constant/variable rate detection, constant-rate
  conversion, frame-aligned audio extraction and chunking, safety limits
- Processor job runner: claim, heartbeat, retry, S3 transfer, Whisper calls,
  signed webhooks, and roll-up of jobs whose webhook was lost
- Chat route: Claude rough-cut generation with structured output, correction
  of invalid cuts, versioning and usage recording

Not built yet:

- FCPXML/EDL generation
- Cleanup worker that deletes expired objects from S3 and purges deleted projects
- UI
