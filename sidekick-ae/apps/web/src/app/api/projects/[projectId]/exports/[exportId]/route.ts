import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject, isUuid } from "@/lib/authz";
import { presignDownload } from "@/lib/s3";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string; exportId: string }> };

/** Export status. A fresh short-lived download URL is signed on every call once the file is ready. */
export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId, exportId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project || !isUuid(exportId)) return notFound();

  const exp = await prisma.export.findFirst({ where: { id: exportId, projectId: project.id }, include: { asset: true } });
  if (!exp) return notFound();

  let downloadUrl: string | null = null;
  if (exp.status === "READY" && exp.asset?.status === "READY") {
    downloadUrl = await presignDownload({
      bucket: exp.asset.bucket,
      key: exp.asset.s3Key,
      filename: exp.filename,
      expiresInSeconds: 15 * 60,
    });
  }
  return json({
    id: exp.id,
    format: exp.format,
    status: exp.status,
    filename: exp.filename,
    error: exp.error,
    expiresAt: exp.expiresAt,
    downloadUrl,
  });
}
