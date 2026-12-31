"""The runner against a real Postgres (the web app's migrations), a mock S3 and real ffmpeg."""

from __future__ import annotations

import json
import os
import subprocess
import uuid
from pathlib import Path

import pytest

psycopg = pytest.importorskip("psycopg")
moto = pytest.importorskip("moto")
boto3 = pytest.importorskip("boto3")

from psycopg.rows import dict_row  # noqa: E402
from psycopg.types.json import Jsonb  # noqa: E402

from sidekick_processor.db import JobStore  # noqa: E402
from sidekick_processor.errors import ConfigError, JobLost, TransientError  # noqa: E402
from sidekick_processor.probe import probe_media  # noqa: E402
from sidekick_processor.storage import S3Storage  # noqa: E402
from sidekick_processor.worker import Worker  # noqa: E402

BASE_URL = os.environ.get("PROCESSOR_TEST_DATABASE_BASE", "postgresql://sidekick:sidekick@localhost:5432")
DB_NAME = "sidekickae_processor_test"
DB_URL = f"{BASE_URL}/{DB_NAME}"
WEB_DIR = Path(__file__).resolve().parents[2] / "web"
BUCKET = "sidekick-test"
LIMITS = {"maxFileSizeBytes": 20 * 1024**3, "maxDurationSeconds": 14400, "maxPixelCount": 8192 * 4320,
          "maxStreamCount": 16, "probeTimeoutSeconds": 60, "transcodeTimeoutSeconds": 600}


@pytest.fixture(scope="session")
def database() -> str:
    try:
        with psycopg.connect(f"{BASE_URL}/postgres", autocommit=True, connect_timeout=3) as conn:
            if not conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DB_NAME,)).fetchone():
                conn.execute(f'CREATE DATABASE "{DB_NAME}"')
    except psycopg.OperationalError:
        pytest.skip("Postgres is not reachable")
    subprocess.run(["npx", "prisma", "migrate", "deploy"], cwd=WEB_DIR, check=True, capture_output=True,
                   env={**os.environ, "DATABASE_URL": DB_URL})
    return DB_URL


@pytest.fixture()
def db(database):
    with psycopg.connect(database, autocommit=True, row_factory=dict_row) as conn:
        tables = conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'").fetchall()
        conn.execute("TRUNCATE " + ", ".join(f'"{t["tablename"]}"' for t in tables) + " CASCADE")
        yield conn


@pytest.fixture()
def s3():
    with moto.mock_aws():
        os.environ.setdefault("AWS_ACCESS_KEY_ID", "test")
        os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "test")
        client = boto3.client("s3", region_name="us-east-1")
        client.create_bucket(Bucket=BUCKET)
        yield client


class FakeTranscriber:
    def __init__(self, error: Exception | None = None):
        self.calls: list[dict] = []
        self.error = error

    def transcribe(self, audio, *, model, language):
        self.calls.append({"name": audio.name, "model": model, "language": language, "size": audio.stat().st_size})
        if self.error:
            raise self.error
        return {"language": "english", "text": "Hello there. This is the tone.",
                "segments": [{"start": 0.2, "end": 0.9, "text": " Hello there."}, {"start": 1.0, "end": 2.6, "text": " This is the tone."}],
                "words": [{"word": "Hello", "start": 0.2, "end": 0.5}, {"word": "there.", "start": 0.5, "end": 0.9},
                          {"word": "This", "start": 1.0, "end": 1.3}, {"word": "is", "start": 1.3, "end": 1.5},
                          {"word": "the", "start": 1.5, "end": 1.7}, {"word": "tone.", "start": 1.7, "end": 2.6}]}


class Notified:
    def __init__(self):
        self.ids: list[str] = []

    def job_updated(self, job_id: str) -> bool:
        self.ids.append(job_id)
        return True


class World:
    """One project with helpers to add clips and jobs the way Next.js would."""

    def __init__(self, db, s3, database):
        self.db, self.s3 = db, s3
        self.store = JobStore(database)
        self.transcriber = FakeTranscriber()
        self.notified = Notified()
        self.storage = S3Storage(region="us-east-1")
        self.worker = Worker(store=self.store, storage=self.storage, transcriber=self.transcriber, notifier=self.notified)
        self.user_id, self.project_id = uuid.uuid4(), uuid.uuid4()
        db.execute('INSERT INTO "User" ("id", "email", "updatedAt") VALUES (%s, %s, now())', (self.user_id, f"{self.user_id}@example.test"))
        db.execute('INSERT INTO "Project" ("id", "userId", "name", "updatedAt") VALUES (%s, %s, %s, now())', (self.project_id, self.user_id, "Interview"))

    def clip(self, file: Path | None, *, status="INGESTING", filename="interview.mp4"):
        asset_id, clip_id = uuid.uuid4(), uuid.uuid4()
        key = f"projects/{self.project_id}/uploads/{asset_id}/{filename}"
        if file is not None:
            self.s3.upload_file(str(file), BUCKET, key)
        self.db.execute(
            """INSERT INTO "MediaAsset" ("id", "projectId", "kind", "status", "bucket", "s3Key", "filename", "contentType", "updatedAt")
               VALUES (%s, %s, 'ORIGINAL', 'READY', %s, %s, %s, 'video/mp4', now())""",
            (asset_id, self.project_id, BUCKET, key, filename))
        self.db.execute(
            """INSERT INTO "Clip" ("id", "projectId", "role", "status", "originalAssetId", "updatedAt")
               VALUES (%s, %s, 'AROLL', %s::"ClipStatus", %s, now())""",
            (clip_id, self.project_id, status, asset_id))
        self.db.execute('UPDATE "MediaAsset" SET "clipId" = %s WHERE "id" = %s', (clip_id, asset_id))
        return clip_id, {"assetId": str(asset_id), "bucket": BUCKET, "s3Key": key}

    def job(self, type_: str, clip_id, input_: dict, *, max_attempts=3, limits=None):
        job_id = uuid.uuid4()
        if type_ in ("INGEST", "NORMALIZE_CFR", "TRANSCRIBE"):
            input_ = {"clipId": str(clip_id), "limits": {**LIMITS, **(limits or {})}, **input_}
        self.db.execute(
            """INSERT INTO "ProcessingJob" ("id", "projectId", "clipId", "type", "inputJson", "maxRuntimeSeconds",
                                            "maxAttempts", "staleAfter", "updatedAt")
               VALUES (%s, %s, %s, %s::"JobType", %s, 600, %s, (now() AT TIME ZONE 'utc') + interval '25 minutes',
                       (now() AT TIME ZONE 'utc') - interval '1 hour')""",
            (job_id, self.project_id, clip_id, type_, Jsonb(input_), max_attempts))
        return job_id

    def row(self, table: str, id_):
        return self.db.execute(f'SELECT * FROM "{table}" WHERE "id" = %s', (id_,)).fetchone()


@pytest.fixture()
def world(db, s3, database) -> World:
    return World(db, s3, database)


def test_ingest_writes_probe_fields_and_succeeds(world, media):
    clip_id, source = world.clip(media / "cfr.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source})

    assert world.worker.run_job(job_id) == "succeeded"

    job = world.row("ProcessingJob", job_id)
    assert (job["status"], job["attempts"], job["lockedAt"], job["error"]) == ("SUCCEEDED", 1, None, None)
    assert job["finishedAt"] is not None and job["heartbeatAt"] is not None
    assert job["outputJson"] == {
        "isVfr": False, "fpsNum": 30000, "fpsDen": 1001, "durationFrames": 90, "durationSeconds": 3.003,
        "width": 320, "height": 240, "codec": "h264", "audioSampleRate": 48000, "audioChannels": 2,
        "timecodeStartFrame": 108000,
    }
    clip = world.row("Clip", clip_id)
    assert (clip["isVfr"], clip["fpsNum"], clip["fpsDen"], clip["durationFrames"]) == (False, 30000, 1001, 90)
    assert float(clip["durationSecondsDecimal"]) == 3.003
    assert clip["timecodeStartFrame"] == 108000 and clip["probeJson"]["timecode"] == "01:00:00:00"
    assert clip["status"] == "INGESTING"  # roll-up is Next.js's job, not ours
    assert world.notified.ids == [str(job_id)]


def test_a_job_runs_once_however_often_it_is_submitted(world, media):
    clip_id, source = world.clip(media / "cfr.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source})
    assert world.worker.run_job(job_id) == "succeeded"
    assert world.worker.run_job(job_id) == "skipped"
    assert world.worker.run_job(uuid.uuid4()) == "skipped"
    assert world.row("ProcessingJob", job_id)["attempts"] == 1
    assert world.notified.ids == [str(job_id)]


def test_variable_rate_clip_is_converted_uploaded_and_recounted(world, media):
    clip_id, source = world.clip(media / "vfr.mp4", filename="phone clip.mp4")
    assert world.worker.run_job(world.job("INGEST", clip_id, {"source": source})) == "succeeded"
    clip = world.row("Clip", clip_id)
    assert (clip["isVfr"], clip["fpsNum"], clip["fpsDen"]) == (True, 30, 1)

    job_id = world.job("NORMALIZE_CFR", clip_id, {"source": source, "targetFpsNum": 30, "targetFpsDen": 1})
    assert world.worker.run_job(job_id) == "succeeded"

    output = world.row("ProcessingJob", job_id)["outputJson"]
    asset = world.row("MediaAsset", output["normalizedAssetId"])
    assert (asset["kind"], asset["status"], asset["filename"], asset["contentType"]) == ("NORMALIZED_CFR", "READY", "phone clip_cfr.mp4", "video/mp4")
    assert asset["clipId"] == clip_id and asset["projectId"] == world.project_id
    assert asset["s3Key"] == f"projects/{world.project_id}/clips/{clip_id}/normalized/{job_id}.mp4"

    # The stored object is the constant-rate file the row describes.
    local = Path(os.environ.get("PYTEST_TMP", "/tmp")) / f"{job_id}.mp4"
    world.s3.download_file(BUCKET, asset["s3Key"], str(local))
    try:
        import hashlib
        from sidekick_processor.limits import SafetyLimits

        assert local.stat().st_size == asset["sizeBytes"]
        assert hashlib.sha256(local.read_bytes()).hexdigest() == asset["checksumSha256"]
        stored = probe_media(local, SafetyLimits())
    finally:
        local.unlink(missing_ok=True)
    assert (stored.is_vfr, stored.fps_num, stored.fps_den) == (False, 30, 1)

    clip = world.row("Clip", clip_id)
    assert clip["normalizedAssetId"] == asset["id"]
    assert clip["durationFrames"] == stored.duration_frames  # counted in the copy's frames now
    assert clip["isVfr"] is True  # still records what the original was


def test_transcription_stores_segments_and_words_in_samples_and_frames(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1", "language": "en"})

    assert world.worker.run_job(job_id) == "succeeded"

    assert [(c["name"], c["model"], c["language"]) for c in world.transcriber.calls] == [("chunk-0000.flac", "whisper-1", "en")]
    output = world.row("ProcessingJob", job_id)["outputJson"]
    assert (output["segmentCount"], output["wordCount"]) == (2, 6)
    assert abs(output["transcribedSeconds"] - 3.0) < 0.05

    transcript = world.row("Transcript", output["transcriptId"])
    assert (transcript["clipId"], transcript["model"], transcript["language"], transcript["transcriptSampleRate"]) == (clip_id, "whisper-1", "english", 16000)
    assert transcript["plainText"] == "Hello there. This is the tone."
    assert transcript["rawJson"]["chunks"][0]["response"]["text"] == "Hello there. This is the tone."

    segments = world.db.execute('SELECT * FROM "TranscriptSegment" WHERE "transcriptId" = %s ORDER BY "segmentIndex"', (transcript["id"],)).fetchall()
    # sync.mkv is 30 fps: 1.0 s is frame 30 and sample 16000.
    assert [(s["text"], s["startSample"], s["endSample"], s["startFrame"], s["endFrame"]) for s in segments] == [
        ("Hello there.", 3200, 14400, 6, 27),
        ("This is the tone.", 16000, 41600, 30, 78),
    ]
    assert [float(s["startSecDecimal"]) for s in segments] == [0.2, 1.0]
    words = world.db.execute('SELECT * FROM "TranscriptWord" WHERE "transcriptId" = %s ORDER BY "wordIndex"', (transcript["id"],)).fetchall()
    assert [w["word"] for w in words] == ["Hello", "there.", "This", "is", "the", "tone."]
    assert [w["segmentId"] for w in words] == [segments[0]["id"]] * 2 + [segments[1]["id"]] * 4


def test_transcribing_again_replaces_the_previous_transcript(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    for _ in range(2):
        assert world.worker.run_job(world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"})) == "succeeded"
    assert world.db.execute('SELECT count(*) AS n FROM "Transcript" WHERE "clipId" = %s', (clip_id,)).fetchone()["n"] == 1
    assert world.db.execute('SELECT count(*) AS n FROM "TranscriptSegment" WHERE "clipId" = %s', (clip_id,)).fetchone()["n"] == 2


def test_variable_rate_file_is_refused_for_transcription(world, media):
    clip_id, source = world.clip(media / "vfr.mp4", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"})
    assert world.worker.run_job(job_id) == "failed"
    assert "converted before transcription" in world.row("ProcessingJob", job_id)["error"]
    assert world.transcriber.calls == []


def test_hostile_file_is_quarantined(world, media):
    clip_id, source = world.clip(media / "concat.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source})
    assert world.worker.run_job(job_id) == "quarantined"
    job = world.row("ProcessingJob", job_id)
    assert job["status"] == "FAILED"
    assert job["outputJson"] == {"quarantined": True, "reason": "container format is not an allowed media container"}
    assert world.row("Clip", clip_id)["fpsNum"] is None
    assert world.notified.ids == [str(job_id)]


def test_playlist_is_never_followed(world, media):
    # Downloads are saved without their extension, so ffmpeg does not even take this for a
    # playlist: it is rejected as unreadable rather than quarantined. Either way it is not opened.
    clip_id, source = world.clip(media / "playlist.m3u8", filename="clip.m3u8")
    job_id = world.job("INGEST", clip_id, {"source": source})
    assert world.worker.run_job(job_id) in ("failed", "quarantined")
    assert world.row("ProcessingJob", job_id)["status"] == "FAILED"
    assert world.row("Clip", clip_id)["fpsNum"] is None


def test_oversized_file_is_quarantined_without_being_downloaded(world, media, monkeypatch):
    clip_id, source = world.clip(media / "cfr.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source}, limits={"maxFileSizeBytes": 1000})
    monkeypatch.setattr(world.storage, "download", lambda *a, **k: pytest.fail("downloaded an oversized file"))
    assert world.worker.run_job(job_id) == "quarantined"
    assert "the limit is 1000" in world.row("ProcessingJob", job_id)["error"]


def test_missing_and_unreadable_uploads_fail_plainly(world, media):
    missing_clip, missing = world.clip(None)
    job_a = world.job("INGEST", missing_clip, {"source": missing})
    assert world.worker.run_job(job_a) == "failed"
    assert world.row("ProcessingJob", job_a)["error"] == "the uploaded file is missing from storage"

    junk_clip, junk = world.clip(media / "garbage.mp4")
    job_b = world.job("INGEST", junk_clip, {"source": junk})
    assert world.worker.run_job(job_b) == "failed"
    job = world.row("ProcessingJob", job_b)
    assert (job["error"], job["outputJson"]) == ("file is not readable as video", None)


def test_transient_failure_is_retried_then_fails_after_the_last_attempt(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"}, max_attempts=2)
    world.transcriber.error = TransientError("transcription service unavailable (HTTP 503)")

    assert world.worker.run_job(job_id) == "requeued"
    job = world.row("ProcessingJob", job_id)
    assert (job["status"], job["attempts"], job["lockedAt"]) == ("PENDING", 1, None)
    assert "attempt 1 failed" in job["error"]
    assert world.notified.ids == []  # nothing final to report yet
    assert world.store.pending_ids(["TRANSCRIBE"]) == []  # waiting out its backoff

    world.db.execute("""UPDATE "ProcessingJob" SET "updatedAt" = "updatedAt" - interval '5 minutes' WHERE "id" = %s""", (job_id,))
    assert world.store.pending_ids(["TRANSCRIBE"]) == [job_id]
    assert world.worker.run_job(job_id) == "failed"
    job = world.row("ProcessingJob", job_id)
    assert (job["status"], job["attempts"]) == ("FAILED", 2)
    assert job["error"] == "Processing failed after 2 attempts: transcription service unavailable (HTTP 503)"
    assert world.db.execute('SELECT count(*) AS n FROM "Transcript"').fetchone()["n"] == 0


def test_retry_succeeds_once_the_service_is_back(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"})
    world.transcriber.error = TransientError("down")
    assert world.worker.run_job(job_id) == "requeued"
    world.transcriber.error = None
    assert world.worker.run_job(job_id) == "succeeded"
    assert world.row("ProcessingJob", job_id)["attempts"] == 2
    assert world.row("ProcessingJob", job_id)["error"] is None


def test_unexpected_errors_do_not_leak_details_into_the_job(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"}, max_attempts=1)
    world.transcriber.error = RuntimeError("secret internal detail /srv/keys")
    assert world.worker.run_job(job_id) == "failed"
    assert world.row("ProcessingJob", job_id)["error"] == "Processing failed after 1 attempts: unexpected processing error"


def test_bad_api_credentials_fail_at_once(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"})
    world.transcriber.error = ConfigError("rejected")
    assert world.worker.run_job(job_id) == "failed"
    job = world.row("ProcessingJob", job_id)
    assert (job["attempts"], job["error"]) == (1, "Processing is not configured correctly")


def test_job_failed_by_reconciliation_mid_run_writes_nothing(world, media):
    clip_id, source = world.clip(media / "sync.mkv", status="TRANSCRIBING")
    job_id = world.job("TRANSCRIBE", clip_id, {"source": source, "model": "whisper-1"})

    class DeadlinePasses(FakeTranscriber):
        def transcribe(self, audio, **kwargs):
            # Next.js reconciliation fails the job while we are waiting on the API.
            world.db.execute("""UPDATE "ProcessingJob" SET "status" = 'FAILED', "error" = 'deadline' WHERE "id" = %s""", (job_id,))
            return super().transcribe(audio, **kwargs)

    world.worker = Worker(store=world.store, storage=world.storage, transcriber=DeadlinePasses(), notifier=world.notified)
    assert world.worker.run_job(job_id) == "lost"
    assert world.row("ProcessingJob", job_id)["error"] == "deadline"  # their verdict stands
    assert world.db.execute('SELECT count(*) AS n FROM "Transcript"').fetchone()["n"] == 0
    assert world.notified.ids == []


def test_heartbeat_stops_work_when_the_job_is_gone(world, media):
    clip_id, source = world.clip(media / "cfr.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source})
    job = world.store.claim(job_id)
    world.store.heartbeat(job.id)
    world.db.execute("""UPDATE "ProcessingJob" SET "status" = 'CANCELED' WHERE "id" = %s""", (job_id,))
    with pytest.raises(JobLost):
        world.store.heartbeat(job.id)


def test_claim_resets_the_deadline_to_the_runtime_budget(world, media):
    clip_id, source = world.clip(media / "cfr.mp4")
    job_id = world.job("INGEST", clip_id, {"source": source})
    world.store.claim(job_id)
    row = world.db.execute("""SELECT extract(epoch FROM "staleAfter" - (now() AT TIME ZONE 'utc')) AS left FROM "ProcessingJob" WHERE "id" = %s""", (job_id,)).fetchone()
    assert 590 < float(row["left"]) <= 600  # maxRuntimeSeconds, in UTC like Prisma writes it


def test_exports_fail_clearly_until_they_exist(world):
    job_id = uuid.uuid4()
    world.db.execute(
        """INSERT INTO "ProcessingJob" ("id", "projectId", "type", "inputJson", "maxRuntimeSeconds", "staleAfter", "updatedAt")
           VALUES (%s, %s, 'EXPORT_FCPXML', '{}', 300, now() + interval '1 hour', now() - interval '1 hour')""", (job_id, world.project_id))
    assert world.worker.run_job(job_id) == "failed"
    assert world.row("ProcessingJob", job_id)["error"] == "FCPXML export is not available yet"


def test_rough_cut_jobs_are_left_for_nextjs(world):
    job_id = uuid.uuid4()
    world.db.execute(
        """INSERT INTO "ProcessingJob" ("id", "projectId", "type", "inputJson", "maxRuntimeSeconds", "staleAfter", "updatedAt")
           VALUES (%s, %s, 'GENERATE_ROUGHCUT', '{}', 300, now() + interval '1 hour', now() - interval '1 hour')""", (job_id, world.project_id))
    from sidekick_processor.worker import RUNNABLE_TYPES

    assert world.store.pending_ids(RUNNABLE_TYPES) == []
    assert "GENERATE_ROUGHCUT" not in RUNNABLE_TYPES
