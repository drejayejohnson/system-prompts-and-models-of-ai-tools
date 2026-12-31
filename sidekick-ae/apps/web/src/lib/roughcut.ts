import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** What the model is asked to return through the generate_rough_cut tool. */
export const roughCutProposalSchema = z.object({
  rationale: z.string().min(1).max(4000),
  segments: z
    .array(
      z.object({
        clipId: z.string().uuid(),
        sourceStartFrame: z.number().int(),
        sourceEndFrame: z.number().int(),
        text: z.string().min(1),
      })
    )
    .min(1)
    .max(500),
});
export type RoughCutProposal = z.infer<typeof roughCutProposalSchema>;

export interface ValidatedSegment {
  clipId: string;
  order: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  displayText: string;
  transcriptSegmentId: string | null;
}

export type RoughCutValidation =
  | { ok: true; rationale: string; segments: ValidatedSegment[] }
  | { ok: false; errors: string[] };

/**
 * Check a model-proposed cut against what is actually in the project. Nothing
 * the model says is trusted: every clip must belong to this project, be A-roll,
 * be transcribed, and every range must be a non-empty range inside the clip.
 */
export async function validateRoughCutProposal(projectId: string, raw: unknown): Promise<RoughCutValidation> {
  const parsed = roughCutProposalSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  const proposal = parsed.data;

  const clipIds = [...new Set(proposal.segments.map((s) => s.clipId))];
  const clips = await prisma.clip.findMany({
    where: { id: { in: clipIds }, projectId },
    select: { id: true, role: true, status: true, durationFrames: true },
  });
  const byId = new Map(clips.map((c) => [c.id, c]));

  const errors: string[] = [];
  proposal.segments.forEach((s, i) => {
    const at = `segments.${i}`;
    const clip = byId.get(s.clipId);
    if (!clip) return void errors.push(`${at}: clip ${s.clipId} is not in this project`);
    if (clip.role !== "AROLL") errors.push(`${at}: clip ${s.clipId} is not A-roll`);
    if (clip.status !== "TRANSCRIBED") errors.push(`${at}: clip ${s.clipId} is not transcribed`);
    if (s.sourceStartFrame < 0) errors.push(`${at}: sourceStartFrame is negative`);
    if (s.sourceEndFrame <= s.sourceStartFrame) errors.push(`${at}: range is empty or reversed`);
    if (clip.durationFrames === null) errors.push(`${at}: clip ${s.clipId} has no frame count`);
    else if (s.sourceEndFrame > clip.durationFrames) {
      errors.push(`${at}: sourceEndFrame ${s.sourceEndFrame} is past the clip end (${clip.durationFrames})`);
    }
  });
  if (errors.length > 0) return { ok: false, errors };

  // Link each range to the transcript segment it starts in, when there is one.
  const transcriptSegments = await prisma.transcriptSegment.findMany({
    where: { clipId: { in: clipIds } },
    select: { id: true, clipId: true, startFrame: true, endFrame: true },
  });
  const segments = proposal.segments.map((s, order) => ({
    clipId: s.clipId,
    order,
    sourceStartFrame: s.sourceStartFrame,
    sourceEndFrame: s.sourceEndFrame,
    displayText: s.text,
    transcriptSegmentId:
      transcriptSegments.find(
        (t) => t.clipId === s.clipId && t.startFrame <= s.sourceStartFrame && s.sourceStartFrame < t.endFrame
      )?.id ?? null,
  }));
  return { ok: true, rationale: proposal.rationale, segments };
}

/**
 * Persist a validated cut as the next version and make it the project's active
 * cut. Version numbers are allocated under a per-project row lock. Pass `db`
 * to make it part of a transaction the caller already has open.
 */
export async function saveRoughCut(
  args: { projectId: string; prompt: string; rationale: string; segments: ValidatedSegment[] },
  db?: Prisma.TransactionClient
) {
  const run = async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT 1 FROM "Project" WHERE "id" = ${args.projectId}::uuid FOR UPDATE`;
    const latest = await tx.roughCut.aggregate({ where: { projectId: args.projectId }, _max: { version: true } });
    const roughCut = await tx.roughCut.create({
      data: {
        projectId: args.projectId,
        version: (latest._max.version ?? 0) + 1,
        prompt: args.prompt,
        rationale: args.rationale,
        status: "READY",
        segments: { create: args.segments },
      },
      include: { segments: { orderBy: { order: "asc" } } },
    });
    await tx.project.update({ where: { id: args.projectId }, data: { activeRoughCutId: roughCut.id } });
    return roughCut;
  };
  return db ? run(db) : prisma.$transaction(run);
}
