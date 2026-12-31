"""Job rows in Postgres: the processor's half of the lifecycle.

Mirrors apps/web/src/lib/jobs.ts. Prisma stores DateTime as UTC in
`timestamp(3)` columns without a zone, so every time written here is
`now() AT TIME ZONE 'utc'`.
"""

from __future__ import annotations

import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Iterator

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .errors import JobLost

NOW = "(now() AT TIME ZONE 'utc')"
QUEUE_GRACE_SECONDS = 15 * 60  # QUEUE_GRACE_SECONDS in contracts.ts
RETRY_BACKOFF_SECONDS = 30  # per attempt already made


@dataclass(frozen=True)
class Job:
    id: uuid.UUID
    type: str
    project_id: uuid.UUID
    clip_id: uuid.UUID | None
    export_id: uuid.UUID | None
    input: dict
    attempts: int
    max_attempts: int


class JobStore:
    def __init__(self, database_url: str):
        self._url = database_url

    def _connect(self, autocommit: bool = True) -> psycopg.Connection:
        return psycopg.connect(self._url, autocommit=autocommit, row_factory=dict_row)

    def claim(self, job_id: uuid.UUID | str) -> Job | None:
        """PENDING -> PROCESSING. None if another worker has it or it is not pending."""
        with self._connect() as conn:
            row = conn.execute(
                f"""UPDATE "ProcessingJob"
                       SET "status" = 'PROCESSING', "attempts" = "attempts" + 1,
                           "lockedAt" = {NOW}, "heartbeatAt" = {NOW},
                           "startedAt" = COALESCE("startedAt", {NOW}),
                           "staleAfter" = {NOW} + make_interval(secs => "maxRuntimeSeconds"),
                           "updatedAt" = {NOW}
                     WHERE "id" = %s AND "status" = 'PENDING'
                 RETURNING "id", "type"::text AS type, "projectId", "clipId", "exportId",
                           "inputJson", "attempts", "maxAttempts" """,
                (job_id,),
            ).fetchone()
        if row is None:
            return None
        return Job(row["id"], row["type"], row["projectId"], row["clipId"], row["exportId"],
                   row["inputJson"], row["attempts"], row["maxAttempts"])

    def heartbeat(self, job_id: uuid.UUID) -> None:
        """Record liveness; raises JobLost once the job is no longer PROCESSING."""
        with self._connect() as conn:
            cur = conn.execute(
                f"""UPDATE "ProcessingJob" SET "heartbeatAt" = {NOW}
                     WHERE "id" = %s AND "status" = 'PROCESSING'""",
                (job_id,),
            )
            if cur.rowcount != 1:
                raise JobLost(str(job_id))

    @contextmanager
    def completing(self, job_id: uuid.UUID, output: dict) -> Iterator[psycopg.Cursor]:
        """One transaction: the caller writes the job's artifacts, then the job succeeds.

        If the job was taken away meanwhile, everything rolls back and JobLost is raised.
        """
        with self._connect(autocommit=False) as conn:
            with conn.cursor() as cur:
                yield cur
                cur.execute(
                    f"""UPDATE "ProcessingJob"
                           SET "status" = 'SUCCEEDED', "outputJson" = %s, "lockedAt" = NULL,
                               "finishedAt" = {NOW}, "error" = NULL, "updatedAt" = {NOW}
                         WHERE "id" = %s AND "status" = 'PROCESSING'""",
                    (Jsonb(output), job_id),
                )
                if cur.rowcount != 1:
                    conn.rollback()
                    raise JobLost(str(job_id))
            conn.commit()

    def fail(self, job_id: uuid.UUID, error: str, output: dict | None = None) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                f"""UPDATE "ProcessingJob"
                       SET "status" = 'FAILED', "error" = %s, "lockedAt" = NULL, "finishedAt" = {NOW},
                           "outputJson" = COALESCE(%s, "outputJson"), "updatedAt" = {NOW}
                     WHERE "id" = %s AND "status" = 'PROCESSING'""",
                (error[:2000], Jsonb(output) if output is not None else None, job_id),
            )
            return cur.rowcount == 1

    def requeue(self, job_id: uuid.UUID, reason: str) -> bool:
        """PROCESSING -> PENDING for another attempt, with a fresh queue deadline."""
        with self._connect() as conn:
            cur = conn.execute(
                f"""UPDATE "ProcessingJob"
                       SET "status" = 'PENDING', "lockedAt" = NULL, "error" = %s,
                           "staleAfter" = {NOW} + make_interval(secs => {QUEUE_GRACE_SECONDS} + "maxRuntimeSeconds"),
                           "updatedAt" = {NOW}
                     WHERE "id" = %s AND "status" = 'PROCESSING'""",
                (reason[:2000], job_id),
            )
            return cur.rowcount == 1

    def pending_ids(self, types: list[str], limit: int = 20) -> list[uuid.UUID]:
        """Jobs waiting to be run, oldest first. A retried job waits out its backoff."""
        with self._connect() as conn:
            rows = conn.execute(
                f"""SELECT "id" FROM "ProcessingJob"
                     WHERE "status" = 'PENDING' AND "type"::text = ANY(%s)
                       AND "updatedAt" <= {NOW} - make_interval(secs => "attempts" * {RETRY_BACKOFF_SECONDS})
                  ORDER BY "createdAt" LIMIT %s""",
                (types, limit),
            ).fetchall()
        return [r["id"] for r in rows]

    def status(self, job_id: uuid.UUID) -> str | None:
        with self._connect() as conn:
            row = conn.execute('SELECT "status"::text AS s FROM "ProcessingJob" WHERE "id" = %s', (job_id,)).fetchone()
        return row["s"] if row else None

    def asset_filename(self, asset_id: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute('SELECT "filename" FROM "MediaAsset" WHERE "id" = %s', (asset_id,)).fetchone()
        return row["filename"] if row else None
