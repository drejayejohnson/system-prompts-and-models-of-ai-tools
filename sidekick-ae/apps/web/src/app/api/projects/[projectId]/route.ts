import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { softDeleteProject } from "@/lib/cleanup";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const owned = await findOwnedProject(projectId, userId);
  if (!owned) return notFound();

  const project = await prisma.project.findUnique({
    where: { id: owned.id },
    include: {
      clips: { orderBy: { createdAt: "asc" }, include: { originalAsset: { select: { filename: true, sizeBytes: true } } } },
      chatMessages: { orderBy: { createdAt: "asc" } },
    },
  });
  return json(project);
}

/** Soft delete. Media and rows are purged later, after the grace period. */
export async function DELETE(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const owned = await findOwnedProject(projectId, userId);
  if (!owned) return notFound();

  const project = await softDeleteProject(owned.id);
  return json({ ok: true, purgeAfter: project.purgeAfter });
}
