import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUserId, findOwnedProject } from "@/lib/authz";
import { UPLOAD_SESSION_TTL_MS } from "@/lib/cleanup";
import { DEFAULT_SAFETY_LIMITS } from "@/lib/contracts";
import { isUniqueViolation } from "@/lib/jobs";
import { presignUpload, uploadBucket } from "@/lib/s3";
import { badRequest, json, notFound, readJson, unauthorized } from "@/lib/http";

type Ctx = { params: Promise<{ projectId: string }> };

const PRESIGN_SECONDS = 60 * 60;

const schema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().regex(/^(video|audio)\/[\w.+-]+$/),
  sizeBytes: z.number().int().positive().max(DEFAULT_SAFETY_LIMITS.maxFileSizeBytes),
  role: z.enum(["AROLL", "BROLL"]).default("AROLL"),
});

function safeName(filename: string): string {
  return filename.replace(/[^\w.\-]+/g, "_").slice(-120);
}

/** Create an upload session and a presigned PUT. Repeating the call with the same Idempotency-Key returns the same session. */
export async function POST(req: Request, { params }: Ctx) {
  const userId = await currentUserId();
  if (!userId) return unauthorized();
  const { projectId } = await params;
  const project = await findOwnedProject(projectId, userId);
  if (!project) return notFound();

  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error.flatten());
  const input = parsed.data;
  const idempotencyKey = req.headers.get("idempotency-key") ?? randomUUID();
  const bucket = uploadBucket();

  let session;
  try {
    session = await prisma.uploadSession.create({
      data: {
        projectId: project.id,
        idempotencyKey,
        filename: input.filename,
        contentType: input.contentType,
        sizeBytes: BigInt(input.sizeBytes),
        role: input.role,
        s3Key: `projects/${project.id}/uploads/${randomUUID()}/${safeName(input.filename)}`,
        expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS),
      },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    session = await prisma.uploadSession.findUnique({
      where: { projectId_idempotencyKey: { projectId: project.id, idempotencyKey } },
    });
    if (!session) throw err;
    const same =
      session.filename === input.filename &&
      session.contentType === input.contentType &&
      session.sizeBytes === BigInt(input.sizeBytes) &&
      session.role === input.role;
    if (!same) {
      return json({ error: "Idempotency-Key was already used for a different upload", reason: "payload_mismatch" }, 422);
    }
  }

  if (session.status !== "PENDING") {
    return json({ uploadId: session.id, status: session.status, clipId: session.clipId });
  }
  const uploadUrl = await presignUpload({
    bucket,
    key: session.s3Key,
    contentType: session.contentType,
    sizeBytes: Number(session.sizeBytes),
    expiresInSeconds: PRESIGN_SECONDS,
  });
  return json(
    { uploadId: session.id, status: session.status, uploadUrl, method: "PUT", headers: { "Content-Type": session.contentType }, expiresAt: session.expiresAt },
    201
  );
}
