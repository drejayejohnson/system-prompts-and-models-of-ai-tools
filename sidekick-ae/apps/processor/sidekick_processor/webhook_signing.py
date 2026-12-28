"""Sign processor -> Next.js webhooks with Ed25519.

The canonical string and header names must stay byte-for-byte identical to
apps/web/src/lib/webhook.ts. tests/webhook-crosslang.test.ts in the web app
signs with this module and verifies with the TypeScript side.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import time

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

HEADER_KID = "X-Sidekick-Key-Id"
HEADER_TIMESTAMP = "X-Sidekick-Timestamp"
HEADER_NONCE = "X-Sidekick-Nonce"
HEADER_JOB_ID = "X-Sidekick-Job-Id"
HEADER_SIGNATURE = "X-Sidekick-Signature"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def load_private_key(raw_b64url: str) -> Ed25519PrivateKey:
    """Load a raw 32-byte Ed25519 private key (base64url)."""
    return Ed25519PrivateKey.from_private_bytes(_b64url_decode(raw_b64url))


def public_key_b64url(key: Ed25519PrivateKey) -> str:
    """Raw 32-byte public key (base64url): the value stored in WebhookSigningKey.publicKey."""
    raw = key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw
    )
    return _b64url(raw)


def canonical_string(
    *, kid: str, timestamp: str, nonce: str, job_id: str, method: str, path: str, body: bytes
) -> str:
    body_hash = hashlib.sha256(body).hexdigest()
    return "\n".join(["v1", kid, timestamp, nonce, job_id, method.upper(), path, body_hash])


def sign_webhook(
    key: Ed25519PrivateKey,
    *,
    kid: str,
    job_id: str,
    method: str,
    path: str,
    body: bytes,
    timestamp: int | None = None,
    nonce: str | None = None,
) -> dict[str, str]:
    """Return the headers to send with `body`. A fresh nonce is used per delivery."""
    ts = str(int(time.time()) if timestamp is None else timestamp)
    nonce = nonce or secrets.token_urlsafe(24)
    message = canonical_string(
        kid=kid, timestamp=ts, nonce=nonce, job_id=job_id, method=method, path=path, body=body
    )
    return {
        HEADER_KID: kid,
        HEADER_TIMESTAMP: ts,
        HEADER_NONCE: nonce,
        HEADER_JOB_ID: job_id,
        HEADER_SIGNATURE: _b64url(key.sign(message.encode("utf-8"))),
    }
