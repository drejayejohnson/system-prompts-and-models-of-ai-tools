import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { ChatError, MAX_MESSAGE_CHARS, runChatTurn } from "@/lib/chat";
import { claudeRoughCutModel } from "@/lib/claude";
import { withIdempotency } from "@/lib/idempotency";
import { badRequest, idempotencyError, json, notFound, readJson, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

// The model can take a few minutes on a long interview.
export const maxDuration = 300;

const bodySchema = z.object({ message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS) });

/** The project's conversation with the assistant, oldest first. */
export async function GET(_req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const messages = await prisma.chatMessage.findMany({
    where: { projectId: project.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, role: true, content: true, roughCutId: true, createdAt: true },
  });
  return json({ messages });
}

/**
 * Send a message to the assistant. Answers when the reply is ready: 201 with
 * the assistant's message and, if it made one, the new rough cut (which is now
 * the project's active cut).
 */
export async function POST(req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const parsed = bodySchema.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error.flatten());

  try {
    const result = await withIdempotency(
      {
        userId,
        projectId: project.id,
        route: `POST /api/projects/${project.id}/chat`,
        key: req.headers.get("idempotency-key"),
        requestBody: parsed.data,
      },
      async () => {
        const turn = await runChatTurn({ projectId: project.id, userId, message: parsed.data.message, model: claudeRoughCutModel() });
        // Round-trip through JSON so the stored copy for replays is what was sent.
        return { status: 201, body: JSON.parse(JSON.stringify(turn)) as unknown, jobId: turn.jobId };
      }
    );
    return json(result.body, result.status);
  } catch (err) {
    if (err instanceof ChatError) return json({ error: err.message, code: err.code }, err.status);
    const res = idempotencyError(err);
    if (res) return res;
    throw err;
  }
}
