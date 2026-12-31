"""Tell Next.js a job changed. A notification only: the job row is the truth."""

from __future__ import annotations

import json
import logging
import time

from .webhook_signing import load_private_key, sign_webhook

log = logging.getLogger(__name__)
WEBHOOK_PATH = "/api/webhooks/processor"


class WebhookNotifier:
    def __init__(self, *, web_url: str, key_id: str, private_key: str, client=None, attempts: int = 4,
                 backoff_seconds: float = 1.0, sleep=time.sleep):
        import httpx

        self._url = web_url.rstrip("/") + WEBHOOK_PATH
        self._kid = key_id
        self._key = load_private_key(private_key)
        self._client = client or httpx.Client(timeout=10)
        self._attempts = attempts
        self._backoff = backoff_seconds
        self._sleep = sleep

    def job_updated(self, job_id: str) -> bool:
        """Deliver, retrying a few times. False if it never got through.

        A lost notification is not fatal: Next.js reconciliation rolls up
        finished jobs it was never told about.
        """
        import httpx

        body = json.dumps({"event": "job.updated", "jobId": job_id}, separators=(",", ":")).encode()
        for attempt in range(1, self._attempts + 1):
            # Signed per attempt: each delivery needs its own nonce and a fresh timestamp.
            headers = sign_webhook(self._key, kid=self._kid, job_id=job_id, method="POST", path=WEBHOOK_PATH, body=body)
            try:
                response = self._client.post(self._url, content=body, headers={**headers, "Content-Type": "application/json"})
                if response.status_code < 300:
                    return True
                log.warning("webhook for job %s answered %s", job_id, response.status_code)
                if response.status_code in (400, 401, 403):
                    return False  # rejected, not unreachable: retrying the same thing cannot help
            except httpx.HTTPError as err:
                log.warning("webhook for job %s failed: %s", job_id, type(err).__name__)
            if attempt < self._attempts:
                self._sleep(self._backoff * 2 ** (attempt - 1))
        return False
