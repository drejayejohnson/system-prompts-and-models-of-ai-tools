import { prisma } from "./prisma";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const PROJECT_PURGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Mark database rows expired once their deadline passes. This only touches
 * rows that carry an explicit expiresAt: unfinished upload sessions and assets
 * with a TTL (temp uploads, exports). Original and normalized media of live
 * projects has no expiresAt and is never expired here.
 *
 * Deleting the backing S3 objects is the cleanup worker's job (not built yet);
 * this is the bookkeeping half it will call.
 */
export async function expireStaleRows(now = new Date()) {
  const sessions = await prisma.uploadSession.updateMany({
    where: { status: "PENDING", expiresAt: { lt: now } },
    data: { status: "EXPIRED" },
  });
  const assets = await prisma.mediaAsset.updateMany({
    where: { status: { in: ["PENDING", "READY"] }, expiresAt: { not: null, lt: now } },
    data: { status: "EXPIRED" },
  });
  const exports_ = await prisma.export.updateMany({
    where: { status: "READY", expiresAt: { not: null, lt: now } },
    data: { status: "EXPIRED" },
  });
  return { expiredUploadSessions: sessions.count, expiredAssets: assets.count, expiredExports: exports_.count };
}

/** Soft delete: hide the project now, schedule the hard purge for after the grace period. */
export async function softDeleteProject(projectId: string, now = new Date()) {
  return prisma.project.update({
    where: { id: projectId },
    data: {
      status: "DELETED",
      deletedAt: now,
      purgeAfter: new Date(now.getTime() + PROJECT_PURGE_GRACE_MS),
    },
  });
}
