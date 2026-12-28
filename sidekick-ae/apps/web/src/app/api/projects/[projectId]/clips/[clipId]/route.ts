import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject, isUuid } from "@/lib/authz";
import { json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string; clipId: string }> };

/** One clip with its latest job per type, for polling ingest and transcription progress. */
export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId, clipId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project || !isUuid(clipId)) return notFound();

  const clip = await prisma.clip.findFirst({
    where: { id: clipId, projectId: project.id },
    include: {
      originalAsset: { select: { filename: true, sizeBytes: true, contentType: true, status: true } },
      normalizedAsset: { select: { id: true, status: true } },
      transcript: { select: { id: true, language: true, model: true, plainText: true } },
      jobs: {
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, type: true, status: true, attempts: true, error: true, createdAt: true, finishedAt: true },
      },
    },
  });
  if (!clip) return notFound();
  return json(clip);
}
