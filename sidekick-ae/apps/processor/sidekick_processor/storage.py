"""Object storage as the job handlers need it."""

from __future__ import annotations

from pathlib import Path
from typing import Protocol

from .errors import TransientError


class Storage(Protocol):
    def size(self, bucket: str, key: str) -> int | None:
        """Object size in bytes, or None if it does not exist."""

    def download(self, bucket: str, key: str, dst: Path) -> None: ...

    def upload(self, src: Path, bucket: str, key: str, content_type: str) -> None: ...


class S3Storage:
    def __init__(self, *, region: str, endpoint: str | None = None, access_key_id: str | None = None,
                 secret_access_key: str | None = None):
        import boto3
        from botocore.config import Config

        self._client = boto3.client(
            "s3",
            region_name=region,
            endpoint_url=endpoint,
            aws_access_key_id=access_key_id,
            aws_secret_access_key=secret_access_key,
            config=Config(
                s3={"addressing_style": "path"} if endpoint else {},  # MinIO
                retries={"max_attempts": 5, "mode": "standard"},
                connect_timeout=10,
                read_timeout=120,
            ),
        )

    def size(self, bucket: str, key: str) -> int | None:
        from botocore.exceptions import BotoCoreError, ClientError

        try:
            return int(self._client.head_object(Bucket=bucket, Key=key)["ContentLength"])
        except ClientError as err:
            if err.response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 404:
                return None
            raise TransientError(f"storage error: {err.response.get('Error', {}).get('Code')}") from err
        except BotoCoreError as err:
            raise TransientError("storage is unreachable") from err

    def download(self, bucket: str, key: str, dst: Path) -> None:
        from botocore.exceptions import BotoCoreError, ClientError

        try:
            self._client.download_file(bucket, key, str(dst))
        except (ClientError, BotoCoreError) as err:
            raise TransientError("download from storage failed") from err

    def upload(self, src: Path, bucket: str, key: str, content_type: str) -> None:
        from boto3.exceptions import S3UploadFailedError
        from botocore.exceptions import BotoCoreError, ClientError

        try:
            self._client.upload_file(str(src), bucket, key, ExtraArgs={"ContentType": content_type})
        except (ClientError, BotoCoreError, S3UploadFailedError) as err:
            raise TransientError("upload to storage failed") from err
