import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { withIdempotency } from "@/lib/idempotency";
import { createJob, dispatchJob, isUniqueViolation } from "@/lib/jobs";
import { badRequest, idempotencyError, json, notFound, readJson, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

const schema = z.object({
  format: z.enum(["FCPXML_1_14", "EDL_CMX3600"]),
  roughCutId: z.string().uuid().optional(),
});

const EXTENSION = { FCPXML_1_14: "fcpxml", EDL_CMX3600: "edl" } as const;
const JOB_TYPE = { FCPXML_1_14: "EXPORT_FCPXML", EDL_CMX3600: "EXPORT_EDL" } as const;

/** Queue an export of a rough cut. Only one export per rough cut and format may be in progress. */
export async function POST(req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error.flatten());
  const { format } = parsed.data;
  const roughCutId = parsed.data.roughCutId ?? project.activeRoughCutId;
  if (!roughCutId) return json({ error: "This project has no rough cut to export yet" }, 409);

  const roughCut = await prisma.roughCut.findFirst({ where: { id: roughCutId, projectId: project.id, status: "READY" } });
  if (!roughCut) return notFound();

  try {
    const result = await withIdempotency(
      {
        userId,
        projectId: project.id,
        route: `POST /api/projects/${project.id}/export`,
        key: req.headers.get("idempotency-key"),
        requestBody: { format, roughCutId },
      },
      async () => {
        const base = project.name.replace(/[^\w.\-]+/g, "_").slice(0, 80) || "sidekick";
        try {
          const created = await prisma.$transaction(async (tx) => {
            const exp = await tx.export.create({
              data: {
                projectId: project.id,
                roughCutId,
                format,
                filename: `${base}-v${roughCut.version}.${EXTENSION[format]}`,
              },
            });
            const job = await createJob(
              { type: JOB_TYPE[format], projectId: project.id, roughCutId, exportId: exp.id, input: { exportId: exp.id, roughCutId } },
              tx
            );
            return { exportId: exp.id, jobId: job.id };
          });
          await dispatchJob(created.jobId);
          return { status: 202, body: { ...created, status: "PENDING" }, jobId: created.jobId };
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          const active = await prisma.export.findFirst({
            where: { roughCutId, format, status: { in: ["PENDING", "PROCESSING"] } },
            select: { id: true },
          });
          return {
            status: 409,
            body: { error: "An export of this rough cut in this format is already in progress", exportId: active?.id ?? null },
          };
        }
      }
    );
    return json(result.body, result.status);
  } catch (err) {
    const res = idempotencyError(err);
    if (res) return res;
    throw err;
  }
}
