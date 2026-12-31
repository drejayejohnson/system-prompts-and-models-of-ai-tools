import { Prisma, type JobType, type ProcessingJob } from "@prisma/client";
import { prisma } from "./prisma";
import {
  DEFAULT_SAFETY_LIMITS,
  jobInputSchemas,
  maxRuntimeSecondsFor,
  quarantineOutputSchema,
  QUEUE_GRACE_SECONDS,
  transcribeOutputSchema,
  type JobInput,
} from "./contracts";
import { recordUsage } from "./usage";

export const ACTIVE_JOB_STATUSES = ["PENDING", "PROCESSING"] as const;

/** Another active job already holds the slot guarded by a partial unique index. */
export class ActiveJobConflictError extends Error {
  constructor(public readonly type: JobType) {
    super(`An active ${type} job already exists for this target`);
    this.name = "ActiveJobConflictError";
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

type Db = Prisma.TransactionClient | typeof prisma;

export interface CreateJobArgs<T extends JobType> {
  type: T;
  projectId: string;
  input: JobInput<T>;
  clipId?: string;
  roughCutId?: string;
  exportId?: string;
  clipDurationSeconds?: number | null;
  now?: Date;
}

/**
 * Insert a PENDING job. Concurrency limits are enforced by Postgres partial
 * unique indexes, so two racing callers cannot both succeed; the loser gets
 * ActiveJobConflictError. If called inside a transaction, a conflict aborts
 * that transaction.
 */
export async function createJob<T extends JobType>(
  args: CreateJobArgs<T>,
  db: Db = prisma
): Promise<ProcessingJob> {
  const input = jobInputSchemas[args.type].parse(args.input);
  const now = args.now ?? new Date();
  const maxRuntimeSeconds = maxRuntimeSecondsFor(args.type, args.clipDurationSeconds);
  const staleAfter = new Date(now.getTime() + (QUEUE_GRACE_SECONDS + maxRuntimeSeconds) * 1000);

  try {
    return await db.processingJob.create({
      data: {
        type: args.type,
        projectId: args.projectId,
        clipId: args.clipId,
        roughCutId: args.roughCutId,
        exportId: args.exportId,
        inputJson: input as Prisma.InputJsonValue,
        maxRuntimeSeconds,
        staleAfter,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ActiveJobConflictError(args.type);
    throw err;
  }
}

/**
 * Claim a PENDING job. Returns null if someone else got there first. The
 * runtime deadline restarts from the moment of the claim.
 */
export async function claimJob(jobId: string, now = new Date()): Promise<ProcessingJob | null> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "ProcessingJob"
       SET "status" = 'PROCESSING',
           "attempts" = "attempts" + 1,
           "lockedAt" = ${now},
           "heartbeatAt" = ${now},
           "startedAt" = COALESCE("startedAt", ${now}),
           "staleAfter" = ${now}::timestamp + make_interval(secs => "maxRuntimeSeconds"),
           "updatedAt" = ${now}
     WHERE "id" = ${jobId}::uuid AND "status" = 'PENDING'
 RETURNING "id"`;
  if (rows.length === 0) return null;
  return prisma.processingJob.findUnique({ where: { id: jobId } });
}

/** Record liveness. Does not extend the hard deadline. */
export async function heartbeatJob(jobId: string, now = new Date()): Promise<boolean> {
  const res = await prisma.processingJob.updateMany({
    where: { id: jobId, status: "PROCESSING" },
    data: { heartbeatAt: now },
  });
  return res.count === 1;
}

export async function completeJob(
  jobId: string,
  output: Prisma.InputJsonValue,
  now = new Date()
): Promise<boolean> {
  const res = await prisma.processingJob.updateMany({
    where: { id: jobId, status: "PROCESSING" },
    data: { status: "SUCCEEDED", outputJson: output, lockedAt: null, finishedAt: now, error: null },
  });
  return res.count === 1;
}

export async function failJob(
  jobId: string,
  error: string,
  output?: Prisma.InputJsonValue,
  now = new Date()
): Promise<boolean> {
  const res = await prisma.processingJob.updateMany({
    where: { id: jobId, status: { in: [...ACTIVE_JOB_STATUSES] } },
    data: {
      status: "FAILED",
      error: error.slice(0, 2000),
      lockedAt: null,
      finishedAt: now,
      ...(output === undefined ? {} : { outputJson: output }),
    },
  });
  return res.count === 1;
}

/**
 * Fail every still-active job whose deadline has passed and release its lock.
 * One pass, no polling: callers run this on a schedule.
 */
export async function reconcileStaleJobs(now = new Date()): Promise<string[]> {
  const stale = await prisma.processingJob.findMany({
    where: { status: { in: [...ACTIVE_JOB_STATUSES] }, staleAfter: { lt: now } },
    select: { id: true },
  });
  const failed: string[] = [];
  for (const { id } of stale) {
    const res = await prisma.processingJob.updateMany({
      // Re-check the predicate so a job that finished in the meantime is left alone.
      where: { id, status: { in: [...ACTIVE_JOB_STATUSES] }, staleAfter: { lt: now } },
      data: {
        status: "FAILED",
        error: "Job exceeded its deadline (staleAfter) and was failed by reconciliation",
        lockedAt: null,
        finishedAt: now,
      },
    });
    if (res.count === 1) {
      failed.push(id);
      await syncJobOutcome(id);
    }
  }
  return failed;
}

/**
 * Roll a finished job's outcome up into Clip / Export / RoughCut / Project
 * status. Idempotent: safe to call from the webhook, from reconciliation, or
 * twice in a row.
 */
export async function syncJobOutcome(jobId: string): Promise<void> {
  const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
  if (!job) return;
  if (job.status !== "SUCCEEDED" && job.status !== "FAILED" && job.status !== "CANCELED") return;
  const ok = job.status === "SUCCEEDED";

  switch (job.type) {
    case "INGEST": {
      if (!job.clipId) break;
      if (ok) {
        const moved = await prisma.clip.updateMany({
          where: { id: job.clipId, status: "INGESTING" },
          data: { status: "INGESTED", error: null },
        });
        // A repeated notification must not restart a conversion that already ran and failed.
        const alreadyTried = await prisma.processingJob.count({ where: { clipId: job.clipId, type: "NORMALIZE_CFR" } });
        if (moved.count === 1 || alreadyTried === 0) await enqueueNormalizeIfVfr(job.clipId);
      } else {
        const quarantine = quarantineOutputSchema.safeParse(job.outputJson);
        if (quarantine.success) {
          await quarantineClip(job.clipId, quarantine.data.reason);
        } else {
          await prisma.clip.updateMany({
            where: { id: job.clipId, status: "INGESTING" },
            data: { status: "ERROR", error: job.error ?? "Ingest failed" },
          });
        }
      }
      break;
    }
    case "NORMALIZE_CFR": {
      if (!job.clipId || ok) break;
      await prisma.clip.updateMany({
        where: { id: job.clipId, status: { in: ["INGESTING", "INGESTED"] } },
        data: { status: "ERROR", error: job.error ?? "CFR normalization failed" },
      });
      break;
    }
    case "TRANSCRIBE": {
      if (!job.clipId) break;
      const moved = await prisma.clip.updateMany({
        where: { id: job.clipId, status: "TRANSCRIBING" },
        data: ok
          ? { status: "TRANSCRIBED", error: null }
          : { status: "ERROR", error: job.error ?? "Transcription failed" },
      });
      // Only the caller that made the transition records usage, so it is counted once.
      if (ok && moved.count === 1) await recordTranscriptionUsage(job);
      break;
    }
    case "EXPORT_FCPXML":
    case "EXPORT_EDL": {
      if (!job.exportId) break;
      await prisma.export.updateMany({
        where: { id: job.exportId, status: { in: ["PENDING", "PROCESSING"] } },
        data: ok ? { status: "READY", error: null } : { status: "FAILED", error: job.error ?? "Export failed" },
      });
      break;
    }
    case "GENERATE_ROUGHCUT": {
      if (!job.roughCutId || ok) break;
      await prisma.roughCut.updateMany({
        where: { id: job.roughCutId, status: "GENERATING" },
        data: { status: "FAILED" },
      });
      break;
    }
    case "CLEANUP":
      break;
  }

  await recomputeProjectStatus(job.projectId);
}

async function recordTranscriptionUsage(job: ProcessingJob): Promise<void> {
  const output = transcribeOutputSchema.safeParse(job.outputJson);
  const input = jobInputSchemas.TRANSCRIBE.safeParse(job.inputJson);
  const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { userId: true } });
  if (!output.success || !project) return;
  await recordUsage({
    userId: project.userId,
    projectId: job.projectId,
    jobId: job.id,
    type: "WHISPER_TRANSCRIPTION",
    provider: "openai",
    model: input.success ? input.data.model : undefined,
    transcribedSeconds: output.data.transcribedSeconds,
  });
}

/**
 * Roll up finished jobs whose notification never arrived (processor could not
 * reach us, or we were restarting). Finds the newest job per target that is
 * finished while its target still looks in progress, and syncs it.
 */
export async function syncUnsyncedJobs(now = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT j."id"
      FROM "ProcessingJob" j
      LEFT JOIN "Clip" c ON c."id" = j."clipId"
      LEFT JOIN "Export" e ON e."id" = j."exportId"
     WHERE j."status" IN ('SUCCEEDED', 'FAILED', 'CANCELED')
       AND j."finishedAt" > ${since}
       AND (
            (j."type" = 'INGEST' AND c."status" = 'INGESTING')
         OR (j."type" = 'TRANSCRIBE' AND c."status" = 'TRANSCRIBING')
         OR (j."type" = 'NORMALIZE_CFR' AND j."status" <> 'SUCCEEDED'
             AND c."status" = 'INGESTED' AND c."normalizedAssetId" IS NULL)
         OR (j."type" IN ('EXPORT_FCPXML', 'EXPORT_EDL') AND e."status" IN ('PENDING', 'PROCESSING'))
       )
       AND NOT EXISTS (
            SELECT 1 FROM "ProcessingJob" n
             WHERE n."type" = j."type" AND n."id" <> j."id"
               AND n."clipId" IS NOT DISTINCT FROM j."clipId"
               AND n."exportId" IS NOT DISTINCT FROM j."exportId"
               AND (n."status" IN ('PENDING', 'PROCESSING') OR n."createdAt" > j."createdAt")
       )
     ORDER BY j."finishedAt"`;
  for (const { id } of rows) await syncJobOutcome(id);
  return rows.map((r) => r.id);
}

async function quarantineClip(clipId: string, reason: string): Promise<void> {
  const now = new Date();
  await prisma.$transaction([
    prisma.clip.update({ where: { id: clipId }, data: { status: "QUARANTINED", error: reason } }),
    prisma.mediaAsset.updateMany({
      where: { clipId, status: { in: ["PENDING", "READY"] } },
      data: { status: "QUARANTINED", quarantinedAt: now },
    }),
  ]);
}

async function enqueueNormalizeIfVfr(clipId: string): Promise<void> {
  const clip = await prisma.clip.findUnique({ where: { id: clipId }, include: { originalAsset: true } });
  if (!clip || !clip.isVfr || clip.normalizedAssetId || !clip.fpsNum || !clip.fpsDen) return;
  try {
    const job = await createJob({
      type: "NORMALIZE_CFR",
      projectId: clip.projectId,
      clipId: clip.id,
      clipDurationSeconds: clip.durationSecondsDecimal?.toNumber(),
      input: {
        clipId: clip.id,
        source: {
          assetId: clip.originalAsset.id,
          bucket: clip.originalAsset.bucket,
          s3Key: clip.originalAsset.s3Key,
        },
        targetFpsNum: clip.fpsNum,
        targetFpsDen: clip.fpsDen,
        limits: DEFAULT_SAFETY_LIMITS,
      },
    });
    await dispatchJob(job.id);
  } catch (err) {
    if (!(err instanceof ActiveJobConflictError)) throw err;
  }
}

/** Project status is derived from its clips. DELETED projects are left alone. */
export async function recomputeProjectStatus(projectId: string): Promise<void> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { status: true } });
  if (!project || project.status === "DELETED") return;

  const groups = await prisma.clip.groupBy({ by: ["status"], where: { projectId }, _count: true });
  const count = (...statuses: string[]) =>
    groups.filter((g) => statuses.includes(g.status)).reduce((n, g) => n + g._count, 0);

  const busy = count("UPLOADING", "UPLOADED", "INGESTING", "TRANSCRIBING");
  const usable = count("INGESTED", "TRANSCRIBED");
  const broken = count("ERROR", "QUARANTINED");

  let status: "DRAFT" | "INGESTING" | "READY" | "ERROR" = "DRAFT";
  if (busy > 0) status = "INGESTING";
  else if (usable > 0) status = "READY";
  else if (broken > 0) status = "ERROR";

  if (status !== project.status) {
    await prisma.project.updateMany({
      where: { id: projectId, status: { not: "DELETED" } },
      data: { status },
    });
  }
}

/**
 * Tell the processor a job is waiting. Best effort: the job row is already
 * committed, so a failed dispatch leaves a PENDING job the processor can still
 * pick up, and reconciliation fails it if nobody does.
 */
export async function dispatchJob(jobId: string): Promise<boolean> {
  const url = process.env.PROCESSOR_URL;
  const token = process.env.PROCESSOR_SERVICE_TOKEN;
  if (!url || !token) return false;
  try {
    const res = await fetch(`${url}/jobs/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jobId }),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
