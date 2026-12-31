"""Processor settings, read once from the environment."""

from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    service_token: str  # Next.js -> processor bearer token
    web_url: str  # where webhooks go, e.g. http://localhost:3000
    webhook_key_id: str
    webhook_private_key: str  # raw 32-byte Ed25519 key, base64url
    s3_region: str = "us-east-1"
    s3_endpoint: str | None = None
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    max_concurrent_jobs: int = 2
    poll_seconds: float = 5.0

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "Settings":
        e = os.environ if env is None else env
        missing = [k for k in ("DATABASE_URL", "PROCESSOR_SERVICE_TOKEN", "WEBHOOK_SIGNING_KEY_ID", "WEBHOOK_SIGNING_PRIVATE_KEY") if not e.get(k)]
        if missing:
            raise RuntimeError(f"missing required settings: {', '.join(missing)}")
        return cls(
            database_url=e["DATABASE_URL"],
            service_token=e["PROCESSOR_SERVICE_TOKEN"],
            web_url=e.get("WEB_URL", "http://localhost:3000").rstrip("/"),
            webhook_key_id=e["WEBHOOK_SIGNING_KEY_ID"],
            webhook_private_key=e["WEBHOOK_SIGNING_PRIVATE_KEY"],
            s3_region=e.get("S3_REGION", "us-east-1"),
            s3_endpoint=e.get("S3_ENDPOINT") or None,
            s3_access_key_id=e.get("S3_ACCESS_KEY_ID") or None,
            s3_secret_access_key=e.get("S3_SECRET_ACCESS_KEY") or None,
            openai_api_key=e.get("OPENAI_API_KEY", ""),
            openai_base_url=e.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
            max_concurrent_jobs=int(e.get("PROCESSOR_MAX_CONCURRENT_JOBS", "2")),
            poll_seconds=float(e.get("PROCESSOR_POLL_SECONDS", "5")),
        )
