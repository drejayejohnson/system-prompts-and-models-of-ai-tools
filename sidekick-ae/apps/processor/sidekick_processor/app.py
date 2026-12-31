"""HTTP entry point and job pool.

    uvicorn sidekick_processor.app:app --port 8000

Jobs arrive two ways and both end in `Worker.run_job`, where the atomic claim
makes duplicates harmless:

- `POST /jobs/dispatch` from Next.js, right after it creates a job.
- A poller that picks up PENDING jobs every few seconds: missed dispatches,
  jobs created while the processor was down, and retries after their backoff.
"""

from __future__ import annotations

import hmac
import logging
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from .config import Settings
from .db import JobStore
from .notify import WebhookNotifier
from .storage import S3Storage
from .transcribe import OpenAITranscriber
from .worker import RUNNABLE_TYPES, Worker

log = logging.getLogger(__name__)


class JobPool:
    """Runs jobs on a fixed number of threads; a job id is never queued twice."""

    def __init__(self, worker: Worker, store: JobStore, *, max_concurrent: int, poll_seconds: float):
        self._worker = worker
        self._store = store
        self._max = max_concurrent
        self._executor = ThreadPoolExecutor(max_workers=max_concurrent, thread_name_prefix="job")
        self._poll_seconds = poll_seconds
        self._active: set[str] = set()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._poller: threading.Thread | None = None

    def submit(self, job_id: str) -> bool:
        with self._lock:
            if job_id in self._active or self._stop.is_set():
                return False
            self._active.add(job_id)
        self._executor.submit(self._run, job_id)
        return True

    def _run(self, job_id: str) -> None:
        try:
            self._worker.run_job(job_id)
        except Exception:  # noqa: BLE001 - a broken job must not take the pool down
            log.exception("job %s crashed outside its handler", job_id)
        finally:
            with self._lock:
                self._active.discard(job_id)

    def poll_once(self) -> int:
        """Queue waiting jobs, but only as many as there are free threads."""
        with self._lock:
            free = self._max - len(self._active)
        if free <= 0:
            return 0
        return sum(self.submit(str(job_id)) for job_id in self._store.pending_ids(RUNNABLE_TYPES, limit=free))

    def start(self) -> None:
        def loop() -> None:
            while not self._stop.wait(self._poll_seconds):
                try:
                    self.poll_once()
                except Exception:  # noqa: BLE001 - e.g. database briefly down
                    log.exception("polling for jobs failed")

        self._poller = threading.Thread(target=loop, name="job-poller", daemon=True)
        self._poller.start()

    def stop(self) -> None:
        self._stop.set()
        self._executor.shutdown(wait=False, cancel_futures=True)


class DispatchBody(BaseModel):
    jobId: uuid.UUID


def create_app(settings: Settings | None = None, pool: JobPool | None = None) -> FastAPI:
    state: dict = {"pool": pool, "settings": settings}

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if state["settings"] is None:
            state["settings"] = Settings.from_env()
        s: Settings = state["settings"]
        owns_pool = state["pool"] is None
        if owns_pool:
            store = JobStore(s.database_url)
            worker = Worker(
                store=store,
                storage=S3Storage(region=s.s3_region, endpoint=s.s3_endpoint, access_key_id=s.s3_access_key_id,
                                  secret_access_key=s.s3_secret_access_key),
                transcriber=OpenAITranscriber(api_key=s.openai_api_key, base_url=s.openai_base_url),
                notifier=WebhookNotifier(web_url=s.web_url, key_id=s.webhook_key_id, private_key=s.webhook_private_key),
            )
            state["pool"] = JobPool(worker, store, max_concurrent=s.max_concurrent_jobs, poll_seconds=s.poll_seconds)
            state["pool"].start()
        yield
        if owns_pool:
            state["pool"].stop()

    app = FastAPI(title="Sidekick AE processor", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/healthz")
    def healthz() -> dict:
        return {"ok": True}

    @app.post("/jobs/dispatch", status_code=202)
    def dispatch(body: DispatchBody, authorization: str = Header(default="")) -> dict:
        expected = f"Bearer {state['settings'].service_token}"
        if not hmac.compare_digest(authorization.encode(), expected.encode()):
            raise HTTPException(status_code=401, detail="Unauthorized")
        return {"accepted": state["pool"].submit(str(body.jobId))}

    return app


def _default_app() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    return create_app()


def __getattr__(name: str):
    # `uvicorn sidekick_processor.app:app` builds the app on first use, so
    # importing this module (tests, tooling) never requires the environment.
    if name == "app":
        return _default_app()
    raise AttributeError(name)
