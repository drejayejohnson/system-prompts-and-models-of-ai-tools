-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'INGESTING', 'READY', 'ERROR', 'DELETED');

-- CreateEnum
CREATE TYPE "ClipRole" AS ENUM ('AROLL', 'BROLL');

-- CreateEnum
CREATE TYPE "ClipStatus" AS ENUM ('UPLOADING', 'UPLOADED', 'INGESTING', 'INGESTED', 'TRANSCRIBING', 'TRANSCRIBED', 'ERROR', 'QUARANTINED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM ('PENDING', 'COMPLETED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('ORIGINAL', 'NORMALIZED_CFR', 'EXPORT', 'TEMP_UPLOAD');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('PENDING', 'READY', 'EXPIRED', 'DELETED', 'QUARANTINED');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('INGEST', 'NORMALIZE_CFR', 'TRANSCRIBE', 'GENERATE_ROUGHCUT', 'EXPORT_FCPXML', 'EXPORT_EDL', 'CLEANUP');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'STALE', 'CANCELED');

-- CreateEnum
CREATE TYPE "RoughCutStatus" AS ENUM ('GENERATING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "ExportFormat" AS ENUM ('FCPXML_1_14', 'EDL_CMX3600');

-- CreateEnum
CREATE TYPE "ExportStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "UsageType" AS ENUM ('WHISPER_TRANSCRIPTION', 'CLAUDE_ROUGHCUT', 'STORAGE', 'EXPORT');

-- CreateEnum
CREATE TYPE "WebhookKeyStatus" AS ENUM ('CURRENT', 'PREVIOUS', 'REVOKED');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('ACCEPTED', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" TIMESTAMP(3),
    "name" TEXT,
    "image" TEXT,
    "passwordHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "activeRoughCutId" UUID,
    "deletedAt" TIMESTAMP(3),
    "purgeAfter" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UploadSession" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "role" "ClipRole" NOT NULL DEFAULT 'AROLL',
    "s3Key" TEXT NOT NULL,
    "status" "UploadStatus" NOT NULL DEFAULT 'PENDING',
    "clipId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UploadSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "clipId" UUID,
    "kind" "AssetKind" NOT NULL,
    "status" "AssetStatus" NOT NULL DEFAULT 'PENDING',
    "bucket" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" BIGINT,
    "checksumSha256" TEXT,
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "quarantinedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Clip" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "role" "ClipRole" NOT NULL DEFAULT 'AROLL',
    "status" "ClipStatus" NOT NULL DEFAULT 'UPLOADED',
    "originalAssetId" UUID NOT NULL,
    "normalizedAssetId" UUID,
    "isVfr" BOOLEAN,
    "fpsNum" INTEGER,
    "fpsDen" INTEGER,
    "durationFrames" INTEGER,
    "durationSecondsDecimal" DECIMAL(14,6),
    "width" INTEGER,
    "height" INTEGER,
    "codec" TEXT,
    "audioSampleRate" INTEGER,
    "audioChannels" INTEGER,
    "timecodeStartFrame" INTEGER,
    "probeJson" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Clip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transcript" (
    "id" UUID NOT NULL,
    "clipId" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "language" TEXT,
    "transcriptSampleRate" INTEGER NOT NULL,
    "rawJson" JSONB NOT NULL,
    "plainText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transcript_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranscriptSegment" (
    "id" UUID NOT NULL,
    "transcriptId" UUID NOT NULL,
    "clipId" UUID NOT NULL,
    "segmentIndex" INTEGER NOT NULL,
    "startSample" INTEGER NOT NULL,
    "endSample" INTEGER NOT NULL,
    "startFrame" INTEGER NOT NULL,
    "endFrame" INTEGER NOT NULL,
    "startSecDecimal" DECIMAL(14,6) NOT NULL,
    "endSecDecimal" DECIMAL(14,6) NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "TranscriptSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranscriptWord" (
    "id" UUID NOT NULL,
    "transcriptId" UUID NOT NULL,
    "segmentId" UUID,
    "wordIndex" INTEGER NOT NULL,
    "word" TEXT NOT NULL,
    "startSample" INTEGER NOT NULL,
    "endSample" INTEGER NOT NULL,
    "startFrame" INTEGER NOT NULL,
    "endFrame" INTEGER NOT NULL,

    CONSTRAINT "TranscriptWord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessingJob" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "clipId" UUID,
    "roughCutId" UUID,
    "exportId" UUID,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "lockedAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "staleAfter" TIMESTAMP(3) NOT NULL,
    "maxRuntimeSeconds" INTEGER NOT NULL,
    "inputJson" JSONB NOT NULL,
    "outputJson" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcessingJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "projectId" UUID,
    "route" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" JSONB,
    "jobId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoughCut" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "prompt" TEXT,
    "rationale" TEXT,
    "status" "RoughCutStatus" NOT NULL DEFAULT 'GENERATING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoughCut_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoughCutSegment" (
    "id" UUID NOT NULL,
    "roughCutId" UUID NOT NULL,
    "clipId" UUID NOT NULL,
    "transcriptSegmentId" UUID,
    "order" INTEGER NOT NULL,
    "sourceStartFrame" INTEGER NOT NULL,
    "sourceEndFrame" INTEGER NOT NULL,
    "displayText" TEXT NOT NULL,

    CONSTRAINT "RoughCutSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatMessage" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "roughCutId" UUID,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "tokenCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Export" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "roughCutId" UUID NOT NULL,
    "format" "ExportFormat" NOT NULL,
    "status" "ExportStatus" NOT NULL DEFAULT 'PENDING',
    "assetId" UUID,
    "filename" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Export_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "jobId" UUID,
    "type" "UsageType" NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "transcribedSeconds" DECIMAL(14,3),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "storageBytes" BIGINT,
    "estimatedCostUsdDecimal" DECIMAL(12,6) NOT NULL,
    "metadataJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookSigningKey" (
    "id" UUID NOT NULL,
    "kid" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "status" "WebhookKeyStatus" NOT NULL DEFAULT 'CURRENT',
    "notBefore" TIMESTAMP(3) NOT NULL,
    "notAfter" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookSigningKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" UUID NOT NULL,
    "kid" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "jobId" UUID NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'ACCEPTED',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "Project_activeRoughCutId_key" ON "Project"("activeRoughCutId");

-- CreateIndex
CREATE INDEX "Project_userId_idx" ON "Project"("userId");

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE INDEX "Project_purgeAfter_idx" ON "Project"("purgeAfter");

-- CreateIndex
CREATE UNIQUE INDEX "UploadSession_s3Key_key" ON "UploadSession"("s3Key");

-- CreateIndex
CREATE UNIQUE INDEX "UploadSession_clipId_key" ON "UploadSession"("clipId");

-- CreateIndex
CREATE INDEX "UploadSession_status_expiresAt_idx" ON "UploadSession"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UploadSession_projectId_idempotencyKey_key" ON "UploadSession"("projectId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "MediaAsset_projectId_idx" ON "MediaAsset"("projectId");

-- CreateIndex
CREATE INDEX "MediaAsset_clipId_idx" ON "MediaAsset"("clipId");

-- CreateIndex
CREATE INDEX "MediaAsset_expiresAt_idx" ON "MediaAsset"("expiresAt");

-- CreateIndex
CREATE INDEX "MediaAsset_status_idx" ON "MediaAsset"("status");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_bucket_s3Key_key" ON "MediaAsset"("bucket", "s3Key");

-- CreateIndex
CREATE UNIQUE INDEX "Clip_originalAssetId_key" ON "Clip"("originalAssetId");

-- CreateIndex
CREATE UNIQUE INDEX "Clip_normalizedAssetId_key" ON "Clip"("normalizedAssetId");

-- CreateIndex
CREATE INDEX "Clip_projectId_idx" ON "Clip"("projectId");

-- CreateIndex
CREATE INDEX "Clip_status_idx" ON "Clip"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Transcript_clipId_key" ON "Transcript"("clipId");

-- CreateIndex
CREATE INDEX "TranscriptSegment_clipId_startFrame_idx" ON "TranscriptSegment"("clipId", "startFrame");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptSegment_transcriptId_segmentIndex_key" ON "TranscriptSegment"("transcriptId", "segmentIndex");

-- CreateIndex
CREATE INDEX "TranscriptWord_segmentId_idx" ON "TranscriptWord"("segmentId");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptWord_transcriptId_wordIndex_key" ON "TranscriptWord"("transcriptId", "wordIndex");

-- CreateIndex
CREATE INDEX "ProcessingJob_status_idx" ON "ProcessingJob"("status");

-- CreateIndex
CREATE INDEX "ProcessingJob_staleAfter_idx" ON "ProcessingJob"("staleAfter");

-- CreateIndex
CREATE INDEX "ProcessingJob_projectId_idx" ON "ProcessingJob"("projectId");

-- CreateIndex
CREATE INDEX "IdempotencyKey_expiresAt_idx" ON "IdempotencyKey"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_userId_route_key_key" ON "IdempotencyKey"("userId", "route", "key");

-- CreateIndex
CREATE UNIQUE INDEX "RoughCut_projectId_version_key" ON "RoughCut"("projectId", "version");

-- CreateIndex
CREATE INDEX "RoughCutSegment_clipId_idx" ON "RoughCutSegment"("clipId");

-- CreateIndex
CREATE UNIQUE INDEX "RoughCutSegment_roughCutId_order_key" ON "RoughCutSegment"("roughCutId", "order");

-- CreateIndex
CREATE INDEX "ChatMessage_projectId_createdAt_idx" ON "ChatMessage"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Export_assetId_key" ON "Export"("assetId");

-- CreateIndex
CREATE INDEX "Export_projectId_idx" ON "Export"("projectId");

-- CreateIndex
CREATE INDEX "Export_roughCutId_format_idx" ON "Export"("roughCutId", "format");

-- CreateIndex
CREATE INDEX "UsageEvent_userId_createdAt_idx" ON "UsageEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_projectId_idx" ON "UsageEvent"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookSigningKey_kid_key" ON "WebhookSigningKey"("kid");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_nonce_key" ON "WebhookDelivery"("nonce");

-- CreateIndex
CREATE INDEX "WebhookDelivery_receivedAt_idx" ON "WebhookDelivery"("receivedAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_jobId_idx" ON "WebhookDelivery"("jobId");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_activeRoughCutId_fkey" FOREIGN KEY ("activeRoughCutId") REFERENCES "RoughCut"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UploadSession" ADD CONSTRAINT "UploadSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UploadSession" ADD CONSTRAINT "UploadSession_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Clip" ADD CONSTRAINT "Clip_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Clip" ADD CONSTRAINT "Clip_originalAssetId_fkey" FOREIGN KEY ("originalAssetId") REFERENCES "MediaAsset"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Clip" ADD CONSTRAINT "Clip_normalizedAssetId_fkey" FOREIGN KEY ("normalizedAssetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscriptSegment" ADD CONSTRAINT "TranscriptSegment_transcriptId_fkey" FOREIGN KEY ("transcriptId") REFERENCES "Transcript"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscriptSegment" ADD CONSTRAINT "TranscriptSegment_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscriptWord" ADD CONSTRAINT "TranscriptWord_transcriptId_fkey" FOREIGN KEY ("transcriptId") REFERENCES "Transcript"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscriptWord" ADD CONSTRAINT "TranscriptWord_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "TranscriptSegment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_roughCutId_fkey" FOREIGN KEY ("roughCutId") REFERENCES "RoughCut"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_exportId_fkey" FOREIGN KEY ("exportId") REFERENCES "Export"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ProcessingJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoughCut" ADD CONSTRAINT "RoughCut_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoughCutSegment" ADD CONSTRAINT "RoughCutSegment_roughCutId_fkey" FOREIGN KEY ("roughCutId") REFERENCES "RoughCut"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoughCutSegment" ADD CONSTRAINT "RoughCutSegment_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoughCutSegment" ADD CONSTRAINT "RoughCutSegment_transcriptSegmentId_fkey" FOREIGN KEY ("transcriptSegmentId") REFERENCES "TranscriptSegment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_roughCutId_fkey" FOREIGN KEY ("roughCutId") REFERENCES "RoughCut"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Export" ADD CONSTRAINT "Export_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Export" ADD CONSTRAINT "Export_roughCutId_fkey" FOREIGN KEY ("roughCutId") REFERENCES "RoughCut"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Export" ADD CONSTRAINT "Export_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ProcessingJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────────
-- Hand-written: concurrency guards and sanity checks Prisma's schema language
-- cannot express. These are enforced by Postgres, not by application code.
-- ─────────────────────────────────────────────────────────────────────────────

-- One active rough-cut generation per project.
CREATE UNIQUE INDEX "ProcessingJob_active_roughcut_per_project"
  ON "ProcessingJob" ("projectId")
  WHERE "type" = 'GENERATE_ROUGHCUT' AND "status" IN ('PENDING', 'PROCESSING');

-- One active job of a given type per clip (ingest, normalize, transcribe).
CREATE UNIQUE INDEX "ProcessingJob_active_per_clip_type"
  ON "ProcessingJob" ("clipId", "type")
  WHERE "clipId" IS NOT NULL AND "status" IN ('PENDING', 'PROCESSING');

-- One active job per export row.
CREATE UNIQUE INDEX "ProcessingJob_active_per_export"
  ON "ProcessingJob" ("exportId")
  WHERE "exportId" IS NOT NULL AND "status" IN ('PENDING', 'PROCESSING');

-- One active export per rough cut and format.
CREATE UNIQUE INDEX "Export_active_per_roughcut_format"
  ON "Export" ("roughCutId", "format")
  WHERE "status" IN ('PENDING', 'PROCESSING');

-- Frame ranges are half-open and never empty or reversed.
ALTER TABLE "RoughCutSegment"
  ADD CONSTRAINT "RoughCutSegment_frame_range_check"
  CHECK ("sourceStartFrame" >= 0 AND "sourceEndFrame" > "sourceStartFrame");

ALTER TABLE "TranscriptSegment"
  ADD CONSTRAINT "TranscriptSegment_range_check"
  CHECK ("startFrame" >= 0 AND "endFrame" >= "startFrame" AND "startSample" >= 0 AND "endSample" >= "startSample");

ALTER TABLE "TranscriptWord"
  ADD CONSTRAINT "TranscriptWord_range_check"
  CHECK ("startFrame" >= 0 AND "endFrame" >= "startFrame" AND "startSample" >= 0 AND "endSample" >= "startSample");

-- Frame rate is a positive rational when present.
ALTER TABLE "Clip"
  ADD CONSTRAINT "Clip_fps_check"
  CHECK (("fpsNum" IS NULL AND "fpsDen" IS NULL) OR ("fpsNum" > 0 AND "fpsDen" > 0));

ALTER TABLE "ProcessingJob"
  ADD CONSTRAINT "ProcessingJob_attempts_check"
  CHECK ("attempts" >= 0 AND "maxAttempts" >= 1 AND "maxRuntimeSeconds" > 0);
