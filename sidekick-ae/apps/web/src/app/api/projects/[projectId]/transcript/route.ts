import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { badRequest, json, notFound, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

const querySchema = z.object({
  clipId: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** Transcript segments for the project, optionally filtered by clip or text. */
export async function GET(req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return badRequest(parsed.error.flatten());
  const { clipId, q, cursor, limit } = parsed.data;

  const segments = await prisma.transcriptSegment.findMany({
    where: {
      clip: { projectId: project.id },
      ...(clipId ? { clipId } : {}),
      ...(q ? { text: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: [{ clipId: "asc" }, { segmentIndex: "asc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = segments.slice(0, limit);
  return json({ segments: page, nextCursor: segments.length > limit ? page[page.length - 1]?.id : null });
}
