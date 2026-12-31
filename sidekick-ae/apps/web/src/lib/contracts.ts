/**
 * Job contracts shared between Next.js (job creator) and the Python processor
 * (job runner). `ProcessingJob.inputJson` / `outputJson` must match these
 * shapes for the given `ProcessingJob.type`.
 *
 * Ownership rules:
 * - Next.js creates jobs and owns status roll-ups (Clip.status, Export.status,
 *   Project.status) via `syncJobOutcome`.
 * - The processor claims jobs, heartbeats, writes the artifacts a job produces
 *   (probe fields on Clip, Transcript rows, MediaAsset rows) and sets the final
 *   job status + outputJson. It never writes status roll-ups.
 * - Webhooks only say "job X changed". The job row in Postgres is the truth.
 */
import { z } from "zod";
import type { JobType } from "@prisma/client";

/** Limits the processor must enforce before and while touching untrusted media. */
export const safetyLimitsSchema = z.object({
  maxFileSizeBytes: z.number().int().positive(),
  maxDurationSeconds: z.number().positive(),
  maxPixelCount: z.number().int().positive(),
  maxStreamCount: z.number().int().positive(),
  probeTimeoutSeconds: z.number().int().positive(),
  transcodeTimeoutSeconds: z.number().int().positive(),
});
export type SafetyLimits = z.infer<typeof safetyLimitsSchema>;

export const DEFAULT_SAFETY_LIMITS: SafetyLimits = {
  maxFileSizeBytes: 20 * 1024 ** 3, // 20 GiB
  maxDurationSeconds: 4 * 60 * 60, // 4 hours
  maxPixelCount: 8192 * 4320, // 8K
  maxStreamCount: 16,
  probeTimeoutSeconds: 60,
  transcodeTimeoutSeconds: 4 * 60 * 60,
};

const uuid = z.string().uuid();
const assetRef = z.object({ assetId: uuid, bucket: z.string().min(1), s3Key: z.string().min(1) });

export const ingestInputSchema = z.object({
  clipId: uuid,
  source: assetRef,
  limits: safetyLimitsSchema,
});
export const ingestOutputSchema = z.object({
  isVfr: z.boolean(),
  fpsNum: z.number().int().positive(),
  fpsDen: z.number().int().positive(),
  durationFrames: z.number().int().nonnegative(),
  durationSeconds: z.number().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  codec: z.string(),
  audioSampleRate: z.number().int().positive().nullable(),
  audioChannels: z.number().int().positive().nullable(),
  timecodeStartFrame: z.number().int().nonnegative(),
});

export const normalizeCfrInputSchema = z.object({
  clipId: uuid,
  source: assetRef,
  targetFpsNum: z.number().int().positive(),
  targetFpsDen: z.number().int().positive(),
  limits: safetyLimitsSchema,
});
export const normalizeCfrOutputSchema = z.object({ normalizedAssetId: uuid });

export const transcribeInputSchema = z.object({
  clipId: uuid,
  source: assetRef,
  model: z.literal("whisper-1"),
  language: z.string().min(2).max(8).optional(),
  limits: safetyLimitsSchema,
});
export const transcribeOutputSchema = z.object({
  transcriptId: uuid,
  segmentCount: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  transcribedSeconds: z.number().nonnegative(),
});

export const generateRoughCutInputSchema = z.object({
  prompt: z.string().min(1),
  model: z.string().min(1),
  userMessageId: uuid,
});
export const generateRoughCutOutputSchema = z.object({
  // Null when the turn was answered without making a new cut.
  roughCutId: uuid.nullable(),
  segmentCount: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

export const exportInputSchema = z.object({ exportId: uuid, roughCutId: uuid });
export const exportOutputSchema = z.object({ assetId: uuid, filename: z.string().min(1) });

export const cleanupInputSchema = z.object({}).strict();
export const cleanupOutputSchema = z.object({
  expiredUploadSessions: z.number().int().nonnegative(),
  expiredAssets: z.number().int().nonnegative(),
});

/** Set on a FAILED job's outputJson when the media itself was judged unsafe. */
export const quarantineOutputSchema = z.object({
  quarantined: z.literal(true),
  reason: z.string().min(1),
});

export const jobInputSchemas = {
  INGEST: ingestInputSchema,
  NORMALIZE_CFR: normalizeCfrInputSchema,
  TRANSCRIBE: transcribeInputSchema,
  GENERATE_ROUGHCUT: generateRoughCutInputSchema,
  EXPORT_FCPXML: exportInputSchema,
  EXPORT_EDL: exportInputSchema,
  CLEANUP: cleanupInputSchema,
} satisfies Record<JobType, z.ZodTypeAny>;

export const jobOutputSchemas = {
  INGEST: ingestOutputSchema,
  NORMALIZE_CFR: normalizeCfrOutputSchema,
  TRANSCRIBE: transcribeOutputSchema,
  GENERATE_ROUGHCUT: generateRoughCutOutputSchema,
  EXPORT_FCPXML: exportOutputSchema,
  EXPORT_EDL: exportOutputSchema,
  CLEANUP: cleanupOutputSchema,
} satisfies Record<JobType, z.ZodTypeAny>;

export type JobInput<T extends JobType> = z.infer<(typeof jobInputSchemas)[T]>;
export type JobOutput<T extends JobType> = z.infer<(typeof jobOutputSchemas)[T]>;

/** Body of a processor → Next.js webhook. A notification, never a state transfer. */
export const webhookBodySchema = z.object({
  event: z.literal("job.updated"),
  jobId: uuid,
});

/**
 * Runtime budget per job. Media jobs scale with clip duration so a 90-minute
 * interview is not held to a 5-minute clip's deadline.
 */
export function maxRuntimeSecondsFor(type: JobType, clipDurationSeconds?: number | null): number {
  const d = clipDurationSeconds ?? 0;
  switch (type) {
    case "INGEST":
      return 10 * 60;
    case "NORMALIZE_CFR":
      return Math.ceil(Math.max(15 * 60, d * 2));
    case "TRANSCRIBE":
      return Math.ceil(Math.max(10 * 60, d * 1.5));
    case "GENERATE_ROUGHCUT":
      return 5 * 60;
    case "EXPORT_FCPXML":
    case "EXPORT_EDL":
      return 5 * 60;
    case "CLEANUP":
      return 15 * 60;
  }
}

/** How long a job may wait in PENDING before its runtime budget starts counting. */
export const QUEUE_GRACE_SECONDS = 15 * 60;
