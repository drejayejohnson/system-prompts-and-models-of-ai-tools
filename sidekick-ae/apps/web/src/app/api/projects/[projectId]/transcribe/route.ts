import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { DEFAULT_SAFETY_LIMITS } from "@/lib/contracts";
import { withIdempotency } from "@/lib/idempotency";
import { ActiveJobConflictError, createJob, dispatchJob, recomputeProjectStatus } from "@/lib/jobs";
import { idempotencyError, json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

/** Queue transcription for every ingested A-roll clip that is ready for it. */
export async function POST(req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  try {
    const result = await withIdempotency(
      {
        userId,
        projectId: project.id,
        route: `POST /api/projects/${project.id}/transcribe`,
        key: req.headers.get("idempotency-key"),
        requestBody: {},
      },
      async () => {
        const clips = await prisma.clip.findMany({
          where: { projectId: project.id, role: "AROLL", status: "INGESTED" },
          include: { originalAsset: true, normalizedAsset: true },
        });
        const queued: { clipId: string; jobId: string }[] = [];
        const skipped: { clipId: string; reason: string }[] = [];

        for (const clip of clips) {
          // Variable-frame-rate media is transcribed from its CFR copy so timestamps map to real frames.
          if (clip.isVfr && !clip.normalizedAsset) {
            skipped.push({ clipId: clip.id, reason: "waiting_for_cfr_normalization" });
            continue;
          }
          const source = clip.normalizedAsset ?? clip.originalAsset;
          try {
            const job = await prisma.$transaction(async (tx) => {
              const moved = await tx.clip.updateMany({
                where: { id: clip.id, status: "INGESTED" },
                data: { status: "TRANSCRIBING" },
              });
              if (moved.count === 0) return null;
              return createJob(
                {
                  type: "TRANSCRIBE",
                  projectId: project.id,
                  clipId: clip.id,
                  clipDurationSeconds: clip.durationSecondsDecimal?.toNumber(),
                  input: {
                    clipId: clip.id,
                    source: { assetId: source.id, bucket: source.bucket, s3Key: source.s3Key },
                    model: "whisper-1",
                    limits: DEFAULT_SAFETY_LIMITS,
                  },
                },
                tx
              );
            });
            if (job) queued.push({ clipId: clip.id, jobId: job.id });
            else skipped.push({ clipId: clip.id, reason: "state_changed" });
          } catch (err) {
            if (!(err instanceof ActiveJobConflictError)) throw err;
            skipped.push({ clipId: clip.id, reason: "already_transcribing" });
          }
        }

        await recomputeProjectStatus(project.id);
        await Promise.all(queued.map((q) => dispatchJob(q.jobId)));
        return { status: 202, body: { queued, skipped } };
      }
    );
    return json(result.body, result.status);
  } catch (err) {
    const res = idempotencyError(err);
    if (res) return res;
    throw err;
  }
}
