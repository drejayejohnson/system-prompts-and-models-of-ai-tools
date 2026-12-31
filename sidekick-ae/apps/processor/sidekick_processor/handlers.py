"""What each job type does: fetch media, run the FFmpeg layer, describe the writes.

A handler does the slow work and returns a `JobResult`: the job's `outputJson`
and a function that writes its artifacts. The worker runs that function and
marks the job succeeded in one transaction, so a job is never "succeeded" with
half its rows, and a job that was taken away writes nothing.

Handlers write artifacts only (probe fields, MediaAsset, Transcript rows).
Status roll-ups (Clip.status and friends) belong to Next.js.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from decimal import Decimal
from fractions import Fraction
from pathlib import Path
from typing import Callable

import psycopg
from psycopg.types.json import Jsonb

from .audio import prepare_transcription_audio
from .db import NOW, Job, JobStore
from .limits import SafetyLimits, UnsafeMedia, UnsupportedMedia
from .normalize import normalize_to_cfr
from .probe import ProbeResult, probe_media
from .storage import Storage
from .transcribe import Transcriber, build_transcript


@dataclass(frozen=True)
class JobResult:
    output: dict
    apply: Callable[[psycopg.Cursor], None]


@dataclass(frozen=True)
class Context:
    store: JobStore
    storage: Storage
    transcriber: Transcriber
    work_dir: Path
    heartbeat: Callable[[], None]


def _fetch_source(job: Job, ctx: Context, limits: SafetyLimits) -> Path:
    source = job.input["source"]
    size = ctx.storage.size(source["bucket"], source["s3Key"])
    if size is None:
        raise UnsupportedMedia("the uploaded file is missing from storage")
    if size > limits.max_file_size_bytes:
        raise UnsafeMedia(f"file is {size} bytes; the limit is {limits.max_file_size_bytes}")
    path = ctx.work_dir / "source"
    ctx.storage.download(source["bucket"], source["s3Key"], path)
    ctx.heartbeat()
    return path


def _frame_fields(probe: ProbeResult) -> dict:
    return {
        "fps_num": probe.fps_num,
        "fps_den": probe.fps_den,
        "frames": probe.duration_frames,
        "seconds": Decimal(str(round(probe.duration_seconds, 6))),
        "tc": probe.timecode_start_frame,
    }


def handle_ingest(job: Job, ctx: Context) -> JobResult:
    limits = SafetyLimits.from_json(job.input["limits"])
    probe = probe_media(_fetch_source(job, ctx, limits), limits, on_tick=ctx.heartbeat)

    def apply(cur: psycopg.Cursor) -> None:
        cur.execute(
            f"""UPDATE "Clip"
                   SET "isVfr" = %(vfr)s, "fpsNum" = %(fps_num)s, "fpsDen" = %(fps_den)s,
                       "durationFrames" = %(frames)s, "durationSecondsDecimal" = %(seconds)s,
                       "width" = %(width)s, "height" = %(height)s, "codec" = %(codec)s,
                       "audioSampleRate" = %(rate)s, "audioChannels" = %(channels)s,
                       "timecodeStartFrame" = %(tc)s, "probeJson" = %(probe)s, "updatedAt" = {NOW}
                 WHERE "id" = %(clip)s""",
            {
                **_frame_fields(probe),
                "vfr": probe.is_vfr, "width": probe.width, "height": probe.height, "codec": probe.codec,
                "rate": probe.audio_sample_rate, "channels": probe.audio_channels,
                "probe": Jsonb(probe.to_probe_json()), "clip": job.clip_id,
            },
        )

    return JobResult(probe.to_job_output(), apply)


def handle_normalize(job: Job, ctx: Context) -> JobResult:
    limits = SafetyLimits.from_json(job.input["limits"])
    fps = Fraction(int(job.input["targetFpsNum"]), int(job.input["targetFpsDen"]))
    source_ref = job.input["source"]
    src = _fetch_source(job, ctx, limits)
    source_probe = probe_media(src, limits, on_tick=ctx.heartbeat)

    out = ctx.work_dir / "normalized.mp4"
    copy = normalize_to_cfr(src, out, fps=fps, source_probe=source_probe, limits=limits, on_tick=ctx.heartbeat)

    digest = hashlib.sha256()
    with open(out, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    size = out.stat().st_size
    bucket = source_ref["bucket"]
    # Keyed by job: a retry overwrites its own object and never another job's.
    key = f"projects/{job.project_id}/clips/{job.clip_id}/normalized/{job.id}.mp4"
    original_name = ctx.store.asset_filename(source_ref["assetId"]) or "clip"
    filename = f"{Path(original_name).stem}_cfr.mp4"
    ctx.storage.upload(out, bucket, key, "video/mp4")
    ctx.heartbeat()

    asset_id = uuid.uuid4()

    def apply(cur: psycopg.Cursor) -> None:
        cur.execute(
            f"""INSERT INTO "MediaAsset" ("id", "projectId", "clipId", "kind", "status", "bucket", "s3Key",
                                          "filename", "contentType", "sizeBytes", "checksumSha256", "updatedAt")
                VALUES (%s, %s, %s, 'NORMALIZED_CFR', 'READY', %s, %s, %s, 'video/mp4', %s, %s, {NOW})""",
            (asset_id, job.project_id, job.clip_id, bucket, key, filename, size, digest.hexdigest()),
        )
        # From here on the clip is counted in the copy's frames.
        cur.execute(
            f"""UPDATE "Clip"
                   SET "normalizedAssetId" = %(asset)s, "fpsNum" = %(fps_num)s, "fpsDen" = %(fps_den)s,
                       "durationFrames" = %(frames)s, "durationSecondsDecimal" = %(seconds)s,
                       "width" = %(width)s, "height" = %(height)s, "timecodeStartFrame" = %(tc)s,
                       "updatedAt" = {NOW}
                 WHERE "id" = %(clip)s""",
            {**_frame_fields(copy), "asset": asset_id, "width": copy.width, "height": copy.height, "clip": job.clip_id},
        )

    return JobResult({"normalizedAssetId": str(asset_id)}, apply)


def handle_transcribe(job: Job, ctx: Context) -> JobResult:
    limits = SafetyLimits.from_json(job.input["limits"])
    model = job.input["model"]
    src = _fetch_source(job, ctx, limits)
    probe = probe_media(src, limits, on_tick=ctx.heartbeat)
    if probe.is_vfr:
        # Frames of a variable-rate file are not evenly spaced; transcript frames would be wrong.
        raise UnsupportedMedia("variable-frame-rate clip must be converted before transcription")

    track, chunks = prepare_transcription_audio(src, ctx.work_dir / "audio", source_probe=probe, limits=limits, on_tick=ctx.heartbeat)
    results = []
    for chunk in chunks:
        assert chunk.path is not None
        results.append((chunk, ctx.transcriber.transcribe(chunk.path, model=model, language=job.input.get("language"))))
        ctx.heartbeat()
    rows = build_transcript(results, track, fps=probe.fps, duration_frames=probe.duration_frames)

    transcript_id = uuid.uuid4()
    rate = track.sample_rate

    def seconds(sample: int) -> Decimal:
        return (Decimal(sample) / Decimal(rate)).quantize(Decimal("0.000001"))

    def apply(cur: psycopg.Cursor) -> None:
        cur.execute('DELETE FROM "Transcript" WHERE "clipId" = %s', (job.clip_id,))  # re-transcription replaces
        cur.execute(
            """INSERT INTO "Transcript" ("id", "clipId", "model", "language", "transcriptSampleRate", "rawJson", "plainText")
               VALUES (%s, %s, %s, %s, %s, %s, %s)""",
            (transcript_id, job.clip_id, model, rows.language, rate, Jsonb(rows.raw), rows.plain_text),
        )
        cur.executemany(
            """INSERT INTO "TranscriptSegment" ("id", "transcriptId", "clipId", "segmentIndex", "startSample", "endSample",
                                                "startFrame", "endFrame", "startSecDecimal", "endSecDecimal", "text")
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            [(s.id, transcript_id, job.clip_id, s.index, s.start_sample, s.end_sample, s.start_frame, s.end_frame,
              seconds(s.start_sample), seconds(s.end_sample), s.text) for s in rows.segments],
        )
        cur.executemany(
            """INSERT INTO "TranscriptWord" ("id", "transcriptId", "segmentId", "wordIndex", "word",
                                             "startSample", "endSample", "startFrame", "endFrame")
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            [(uuid.uuid4(), transcript_id, w.segment_id, w.index, w.word, w.start_sample, w.end_sample,
              w.start_frame, w.end_frame) for w in rows.words],
        )

    output = {
        "transcriptId": str(transcript_id),
        "segmentCount": len(rows.segments),
        "wordCount": len(rows.words),
        "transcribedSeconds": round(track.duration_seconds, 3),
    }
    return JobResult(output, apply)


HANDLERS: dict[str, Callable[[Job, Context], JobResult]] = {
    "INGEST": handle_ingest,
    "NORMALIZE_CFR": handle_normalize,
    "TRANSCRIBE": handle_transcribe,
}

# Claimed so they fail at once with a clear message instead of timing out.
NOT_IMPLEMENTED = {"EXPORT_FCPXML": "FCPXML export is not available yet", "EXPORT_EDL": "EDL export is not available yet"}
