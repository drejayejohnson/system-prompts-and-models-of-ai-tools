import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

/** The project's active rough cut, falling back to the newest READY version. */
export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const roughCut = await prisma.roughCut.findFirst({
    where: project.activeRoughCutId
      ? { id: project.activeRoughCutId }
      : { projectId: project.id, status: "READY" },
    orderBy: { version: "desc" },
    include: { segments: { orderBy: { order: "asc" } } },
  });
  if (!roughCut) return notFound();
  return json(roughCut);
}
