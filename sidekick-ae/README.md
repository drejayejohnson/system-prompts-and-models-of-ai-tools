# Sidekick AE

AI assistant editor for interview footage: upload A-roll, transcribe it, ask for
a story edit in chat, and export a frame-accurate timeline to Final Cut Pro
(FCPXML) and EDL.

This directory currently holds the **schema and reliability foundation** and
the **media processor** (ingest, constant-rate conversion, transcription).
Export, chat and UI are not built yet (see Status).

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

Not built yet:

- FCPXML/EDL generation
- `POST /api/projects/:id/chat` (Claude rough-cut generation)
- Cleanup worker that deletes expired objects from S3 and purges deleted projects
- UI
