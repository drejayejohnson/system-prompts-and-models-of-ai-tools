"""Sign one webhook and print the headers as JSON. Used by the cross-language test.

usage: sign_webhook.py <private_key_b64url> <kid> <job_id> <method> <path> <timestamp>
The request body is read from stdin.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sidekick_processor.webhook_signing import load_private_key, public_key_b64url, sign_webhook  # noqa: E402


def main() -> None:
    private_key, kid, job_id, method, path, timestamp = sys.argv[1:7]
    key = load_private_key(private_key)
    headers = sign_webhook(
        key, kid=kid, job_id=job_id, method=method, path=path, body=sys.stdin.buffer.read(), timestamp=int(timestamp)
    )
    print(json.dumps({"headers": headers, "publicKey": public_key_b64url(key)}))


if __name__ == "__main__":
    main()
