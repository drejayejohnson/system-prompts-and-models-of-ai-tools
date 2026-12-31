import base64
import json
import os
import threading
import uuid

import httpx
import pytest

fastapi = pytest.importorskip("fastapi")
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from sidekick_processor.app import JobPool, create_app  # noqa: E402
from sidekick_processor.config import Settings  # noqa: E402
from sidekick_processor.notify import WebhookNotifier  # noqa: E402
from sidekick_processor.webhook_signing import canonical_string  # noqa: E402

PRIVATE = base64.urlsafe_b64encode(os.urandom(32)).rstrip(b"=").decode()
SETTINGS = Settings(database_url="postgresql://unused", service_token="service-token-123", web_url="http://web.test",
                    webhook_key_id="key-1", webhook_private_key=PRIVATE)


class FakeStore:
    def __init__(self, pending):
        self.pending = list(pending)

    def pending_ids(self, types, limit=20):
        return self.pending[:limit]


class FakeWorker:
    def __init__(self):
        self.ran: list[str] = []
        self.gate = threading.Event()
        self.gate.set()

    def run_job(self, job_id):
        self.gate.wait(5)
        self.ran.append(str(job_id))
        return "succeeded"


def test_dispatch_requires_the_service_token_and_queues_the_job():
    worker = FakeWorker()
    pool = JobPool(worker, FakeStore([]), max_concurrent=2, poll_seconds=60)
    job_id = str(uuid.uuid4())
    with TestClient(create_app(SETTINGS, pool)) as client:
        assert client.get("/healthz").json() == {"ok": True}
        assert client.post("/jobs/dispatch", json={"jobId": job_id}).status_code == 401
        assert client.post("/jobs/dispatch", json={"jobId": job_id}, headers={"Authorization": "Bearer wrong"}).status_code == 401
        ok = {"Authorization": "Bearer service-token-123"}
        assert client.post("/jobs/dispatch", json={"jobId": "not-a-uuid"}, headers=ok).status_code == 422
        response = client.post("/jobs/dispatch", json={"jobId": job_id}, headers=ok)
        assert (response.status_code, response.json()) == (202, {"accepted": True})
    pool._executor.shutdown(wait=True)
    assert worker.ran == [job_id]


def test_pool_never_queues_the_same_job_twice_and_respects_its_size():
    worker = FakeWorker()
    worker.gate.clear()  # jobs block until released
    ids = [str(uuid.uuid4()) for _ in range(5)]
    pool = JobPool(worker, FakeStore(ids), max_concurrent=2, poll_seconds=60)
    assert pool.poll_once() == 2  # only as many as there are free threads
    assert pool.poll_once() == 0
    assert pool.submit(ids[0]) is False  # already running
    worker.gate.set()
    pool._executor.shutdown(wait=True)
    assert sorted(worker.ran) == sorted(ids[:2])


def notifier(handler, **kwargs):
    return WebhookNotifier(web_url="http://web.test/", key_id="key-1", private_key=PRIVATE,
                           client=httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda s: None, **kwargs)


def test_webhook_is_signed_and_verifiable_with_the_public_key():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    job_id = str(uuid.uuid4())
    assert notifier(handler).job_updated(job_id) is True
    request = seen[0]
    assert str(request.url) == "http://web.test/api/webhooks/processor"
    assert json.loads(request.content) == {"event": "job.updated", "jobId": job_id}
    h = request.headers
    message = canonical_string(kid=h["x-sidekick-key-id"], timestamp=h["x-sidekick-timestamp"], nonce=h["x-sidekick-nonce"],
                               job_id=h["x-sidekick-job-id"], method="POST", path="/api/webhooks/processor", body=request.content)
    raw = base64.urlsafe_b64decode(PRIVATE + "=" * (-len(PRIVATE) % 4))
    public: Ed25519PublicKey = Ed25519PrivateKey.from_private_bytes(raw).public_key()
    signature = base64.urlsafe_b64decode(h["x-sidekick-signature"] + "==")
    public.verify(signature, message.encode())  # raises if wrong
    assert h["x-sidekick-job-id"] == job_id


def test_webhook_retries_with_a_fresh_nonce_each_time():
    nonces, answers = [], iter([httpx.Response(502), httpx.Response(200)])

    def handler(request):
        nonces.append(request.headers["x-sidekick-nonce"])
        return next(answers)

    assert notifier(handler).job_updated(str(uuid.uuid4())) is True
    assert len(nonces) == 2 and nonces[0] != nonces[1]


def test_webhook_gives_up_quietly_when_rejected_or_unreachable():
    calls = []
    assert notifier(lambda r: calls.append(1) or httpx.Response(401)).job_updated(str(uuid.uuid4())) is False
    assert len(calls) == 1  # a rejection is not retried

    def down(request):
        raise httpx.ConnectError("refused")

    assert notifier(down, attempts=3).job_updated(str(uuid.uuid4())) is False


def test_settings_require_the_essentials():
    with pytest.raises(RuntimeError, match="DATABASE_URL"):
        Settings.from_env({})
    s = Settings.from_env({"DATABASE_URL": "x", "PROCESSOR_SERVICE_TOKEN": "t", "WEBHOOK_SIGNING_KEY_ID": "k",
                           "WEBHOOK_SIGNING_PRIVATE_KEY": PRIVATE, "WEB_URL": "http://web:3000/", "S3_ENDPOINT": ""})
    assert (s.web_url, s.s3_endpoint, s.openai_base_url) == ("http://web:3000", None, "https://api.openai.com/v1")
