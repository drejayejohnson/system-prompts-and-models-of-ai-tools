import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUserId } from "@/lib/authz";
import { withIdempotency } from "@/lib/idempotency";
import { badRequest, idempotencyError, json, readJson, unauthorized } from "@/lib/http";

export async function GET() {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const projects = await prisma.project.findMany({
    where: { userId, deletedAt: null },
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { clips: true } } },
  });
  return json(projects);
}

const createSchema = z.object({ name: z.string().trim().min(1).max(100) });

export async function POST(req: Request) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const body = await readJson(req);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return badRequest(parsed.error.flatten());

  try {
    const result = await withIdempotency(
      { userId, route: "POST /api/projects", key: req.headers.get("idempotency-key"), requestBody: parsed.data },
      async () => {
        const project = await prisma.project.create({ data: { userId, name: parsed.data.name } });
        return { status: 201, body: JSON.parse(JSON.stringify(project)) };
      }
    );
    return json(result.body, result.status);
  } catch (err) {
    const res = idempotencyError(err);
    if (res) return res;
    throw err;
  }
}
