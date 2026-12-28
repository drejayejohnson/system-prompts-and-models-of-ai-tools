import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const clips = await prisma.clip.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "asc" },
    omit: { probeJson: true },
    include: {
      originalAsset: { select: { filename: true, sizeBytes: true, contentType: true } },
      transcript: { select: { id: true, language: true, model: true, _count: { select: { segments: true } } } },
    },
  });
  return json(clips);
}
