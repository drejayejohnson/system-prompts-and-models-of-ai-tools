"""Run one job from claim to final status."""

from __future__ import annotations

import logging
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Callable, Protocol

from .db import Job, JobStore
from .errors import ConfigError, JobLost, TransientError
from .handlers import HANDLERS, NOT_IMPLEMENTED, Context
from .limits import UnsafeMedia, UnsupportedMedia
from .storage import Storage
from .transcribe import Transcriber

log = logging.getLogger(__name__)

RUNNABLE_TYPES = [*HANDLERS, *NOT_IMPLEMENTED]
HEARTBEAT_MIN_INTERVAL_SECONDS = 10.0


class Notifier(Protocol):
    def job_updated(self, job_id: str) -> bool: ...


class Worker:
    def __init__(self, *, store: JobStore, storage: Storage, transcriber: Transcriber, notifier: Notifier,
                 work_root: Path | None = None):
        self._store = store
        self._storage = storage
        self._transcriber = transcriber
        self._notifier = notifier
        self._work_root = work_root

    def run_job(self, job_id: uuid.UUID | str) -> str:
        """Claim and run `job_id`. Returns what happened:

        "skipped"   not pending (someone else has it, or it already finished)
        "succeeded" / "failed" / "quarantined"   final; Next.js was notified
        "requeued"  a transient failure; it will be tried again
        "lost"      taken away while running (deadline or cancel); nothing written
        """
        job = self._store.claim(job_id)
        if job is None:
            return "skipped"
        log.info("job %s (%s) started, attempt %s/%s", job.id, job.type, job.attempts, job.max_attempts)
        outcome = self._run_claimed(job)
        log.info("job %s (%s) %s", job.id, job.type, outcome)
        if outcome in ("succeeded", "failed", "quarantined"):
            self._notifier.job_updated(str(job.id))
        return outcome

    def _run_claimed(self, job: Job) -> str:
        if job.type in NOT_IMPLEMENTED:
            return "failed" if self._store.fail(job.id, NOT_IMPLEMENTED[job.type]) else "lost"
        handler = HANDLERS.get(job.type)
        if handler is None:
            return "failed" if self._store.fail(job.id, f"the processor does not run {job.type} jobs") else "lost"

        try:
            with tempfile.TemporaryDirectory(prefix=f"sidekick-job-{job.id}-", dir=self._work_root) as work:
                ctx = Context(
                    store=self._store,
                    storage=self._storage,
                    transcriber=self._transcriber,
                    work_dir=Path(work),
                    heartbeat=self._heartbeat_for(job),
                )
                result = handler(job, ctx)
                with self._store.completing(job.id, result.output) as cur:
                    result.apply(cur)
            return "succeeded"
        except JobLost:
            return "lost"
        except UnsafeMedia as err:
            return "quarantined" if self._store.fail(job.id, str(err), err.quarantine_output()) else "lost"
        except UnsupportedMedia as err:
            return "failed" if self._store.fail(job.id, str(err)) else "lost"
        except ConfigError as err:
            log.error("job %s: configuration problem: %s", job.id, err)
            return "failed" if self._store.fail(job.id, "Processing is not configured correctly") else "lost"
        except Exception as err:  # noqa: BLE001 - anything else may be worth one more try
            transient = isinstance(err, TransientError)
            log.warning("job %s attempt %s failed: %s", job.id, job.attempts, err, exc_info=not transient)
            reason = str(err) if transient else "unexpected processing error"
            if job.attempts < job.max_attempts:
                return "requeued" if self._store.requeue(job.id, f"attempt {job.attempts} failed: {reason}") else "lost"
            done = self._store.fail(job.id, f"Processing failed after {job.attempts} attempts: {reason}")
            return "failed" if done else "lost"

    def _heartbeat_for(self, job: Job) -> Callable[[], None]:
        """Heartbeat that is cheap to call often and aborts the work once the job is lost."""
        last = [0.0]
        lock = threading.Lock()

        def beat() -> None:
            with lock:
                if time.monotonic() - last[0] < HEARTBEAT_MIN_INTERVAL_SECONDS:
                    return
                last[0] = time.monotonic()
            self._store.heartbeat(job.id)

        return beat
