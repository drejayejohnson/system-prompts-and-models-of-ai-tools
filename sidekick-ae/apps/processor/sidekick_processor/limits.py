"""Safety limits and the two ways media can be turned away.

`SafetyLimits` mirrors `safetyLimitsSchema` in apps/web/src/lib/contracts.ts and
arrives in every media job's inputJson.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SafetyLimits:
    max_file_size_bytes: int = 20 * 1024**3
    max_duration_seconds: float = 4 * 60 * 60
    max_pixel_count: int = 8192 * 4320
    max_stream_count: int = 16
    probe_timeout_seconds: int = 60
    transcode_timeout_seconds: int = 4 * 60 * 60

    @classmethod
    def from_json(cls, data: dict) -> "SafetyLimits":
        return cls(
            max_file_size_bytes=int(data["maxFileSizeBytes"]),
            max_duration_seconds=float(data["maxDurationSeconds"]),
            max_pixel_count=int(data["maxPixelCount"]),
            max_stream_count=int(data["maxStreamCount"]),
            probe_timeout_seconds=int(data["probeTimeoutSeconds"]),
            transcode_timeout_seconds=int(data["transcodeTimeoutSeconds"]),
        )


class MediaError(Exception):
    """Base class. `str(err)` is safe to store in ProcessingJob.error."""


class UnsupportedMedia(MediaError):
    """The file is not something we can edit (corrupt, no video, zero frames).

    The job fails normally; the user can upload a different file.
    """


class UnsafeMedia(MediaError):
    """The file broke a safety limit or tried something only hostile files do.

    The job fails with outputJson `{"quarantined": true, "reason": ...}` and
    Next.js quarantines the clip and its media.
    """

    def quarantine_output(self) -> dict:
        return {"quarantined": True, "reason": str(self)}
