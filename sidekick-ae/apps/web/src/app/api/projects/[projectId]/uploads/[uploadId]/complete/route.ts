import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject, isUuid } from "@/lib/authz";
import { DEFAULT_SAFETY_LIMITS } from "@/lib/contracts";
import { createJob, dispatchJob, recomputeProjectStatus } from "@/lib/jobs";
import { objectSize, uploadBucket } from "@/lib/s3";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string; uploadId: string }> };

/** Confirm the object landed in S3, then create the Clip and queue ingest. Safe to call twice. */
export async function POST(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId, uploadId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project || !isUuid(uploadId)) return notFound();

  const session = await prisma.uploadSession.findFirst({ where: { id: uploadId, projectId: project.id } });
  if (!session) return notFound();
  if (session.status === "COMPLETED") return json({ clipId: session.clipId, status: "COMPLETED" });
  if (session.status !== "PENDING" || session.expiresAt < new Date()) {
    return json({ error: "Upload session has expired" }, 410);
  }

  const bucket = uploadBucket();
  const size = await objectSize(bucket, session.s3Key);
  if (size === null) return json({ error: "Uploaded file was not found in storage" }, 409);
  if (BigInt(size) !== session.sizeBytes) {
    return json({ error: "Uploaded file size does not match the declared size" }, 409);
  }

  const result = await prisma.$transaction(async (tx) => {
    // Only one caller may move the session out of PENDING.
    const claimed = await tx.uploadSession.updateMany({
      where: { id: session.id, status: "PENDING" },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    if (claimed.count === 0) return null;

    const asset = await tx.mediaAsset.create({
      data: {
        projectId: project.id,
        kind: "ORIGINAL",
        status: "READY",
        bucket,
        s3Key: session.s3Key,
        filename: session.filename,
        contentType: session.contentType,
        sizeBytes: session.sizeBytes,
      },
    });
    const clip = await tx.clip.create({
      data: { projectId: project.id, role: session.role, status: "INGESTING", originalAssetId: asset.id },
    });
    await tx.mediaAsset.update({ where: { id: asset.id }, data: { clipId: clip.id } });
    await tx.uploadSession.update({ where: { id: session.id }, data: { clipId: clip.id } });
    const job = await createJob(
      {
        type: "INGEST",
        projectId: project.id,
        clipId: clip.id,
        input: { clipId: clip.id, source: { assetId: asset.id, bucket, s3Key: session.s3Key }, limits: DEFAULT_SAFETY_LIMITS },
      },
      tx
    );
    return { clipId: clip.id, jobId: job.id };
  });

  if (!result) {
    const done = await prisma.uploadSession.findUnique({ where: { id: session.id } });
    return json({ clipId: done?.clipId ?? null, status: done?.status ?? "COMPLETED" });
  }
  await recomputeProjectStatus(project.id);
  await dispatchJob(result.jobId);
  return json({ ...result, status: "COMPLETED" }, 201);
}
