import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { saveRoughCut, validateRoughCutProposal } from "@/lib/roughcut";
import { makeClip, makeProject, resetDb } from "./helpers";

beforeEach(resetDb);

const seg = (clipId: string, start: number, end: number) => ({ clipId, sourceStartFrame: start, sourceEndFrame: end, text: "line" });

async function expectErrors(projectId: string, proposal: unknown, match: RegExp) {
  const result = await validateRoughCutProposal(projectId, proposal);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.errors.join("\n")).toMatch(match);
}

describe("validateRoughCutProposal", () => {
  it("accepts in-range A-roll segments, keeps the proposed order, and links transcript segments", async () => {
    const project = await makeProject();
    const { clip } = await makeClip(project.id, { durationFrames: 3000 });
    const transcript = await prisma.transcript.create({
      data: { clipId: clip.id, model: "whisper-1", transcriptSampleRate: 16000, rawJson: {}, plainText: "x" },
    });
    const ts = await prisma.transcriptSegment.create({
      data: {
        transcriptId: transcript.id, clipId: clip.id, segmentIndex: 0,
        startSample: 0, endSample: 16000, startFrame: 900, endFrame: 1200, startSecDecimal: 30, endSecDecimal: 40, text: "x",
      },
    });

    const result = await validateRoughCutProposal(project.id, {
      rationale: "Open on the strongest line.",
      segments: [seg(clip.id, 900, 1200), seg(clip.id, 0, 300), seg(clip.id, 2700, 3000)],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.segments.map((s) => [s.order, s.sourceStartFrame])).toEqual([[0, 900], [1, 0], [2, 2700]]);
    expect(result.segments[0].transcriptSegmentId).toBe(ts.id);
    expect(result.segments[1].transcriptSegmentId).toBeNull();
  });

  it("rejects clips that do not exist or belong to another project", async () => {
    const project = await makeProject();
    const other = await makeProject();
    const { clip: foreign } = await makeClip(other.id);
    await expectErrors(project.id, { rationale: "r", segments: [seg(randomUUID(), 0, 10)] }, /not in this project/);
    await expectErrors(project.id, { rationale: "r", segments: [seg(foreign.id, 0, 10)] }, /not in this project/);
  });

  it("rejects reversed, empty, negative and out-of-bounds ranges", async () => {
    const project = await makeProject();
    const { clip } = await makeClip(project.id, { durationFrames: 3000 });
    await expectErrors(project.id, { rationale: "r", segments: [seg(clip.id, 500, 100)] }, /empty or reversed/);
    await expectErrors(project.id, { rationale: "r", segments: [seg(clip.id, 100, 100)] }, /empty or reversed/);
    await expectErrors(project.id, { rationale: "r", segments: [seg(clip.id, -5, 100)] }, /negative/);
    await expectErrors(project.id, { rationale: "r", segments: [seg(clip.id, 2900, 3001)] }, /past the clip end/);
  });

  it("rejects B-roll clips and clips that are not transcribed", async () => {
    const project = await makeProject();
    const { clip: broll } = await makeClip(project.id, { role: "BROLL" });
    const { clip: raw } = await makeClip(project.id, { status: "INGESTED" });
    await expectErrors(project.id, { rationale: "r", segments: [seg(broll.id, 0, 10)] }, /not A-roll/);
    await expectErrors(project.id, { rationale: "r", segments: [seg(raw.id, 0, 10)] }, /not transcribed/);
  });

  it("rejects malformed tool output", async () => {
    const project = await makeProject();
    await expectErrors(project.id, { rationale: "r", segments: [] }, /segments/);
    await expectErrors(project.id, { segments: [{ clipId: "x", sourceStartFrame: 1.5, sourceEndFrame: 2, text: "" }] }, /rationale|clipId/);
  });
});

describe("saveRoughCut", () => {
  it("versions cuts sequentially, even when saved concurrently, and tracks the active cut", async () => {
    const project = await makeProject();
    const { clip } = await makeClip(project.id);
    const segments = [{ clipId: clip.id, order: 0, sourceStartFrame: 0, sourceEndFrame: 100, displayText: "a", transcriptSegmentId: null }];
    const save = () => saveRoughCut({ projectId: project.id, prompt: "p", rationale: "r", segments });

    const cuts = await Promise.all([save(), save(), save(), save()]);
    expect(cuts.map((c) => c.version).sort()).toEqual([1, 2, 3, 4]);

    const next = await save();
    expect(next.version).toBe(5);
    expect(next.segments).toHaveLength(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).activeRoughCutId).toBe(next.id);
  });

  it("is stopped by the database if a reversed range ever gets past validation", async () => {
    const project = await makeProject();
    const { clip } = await makeClip(project.id);
    await expect(
      saveRoughCut({
        projectId: project.id, prompt: "p", rationale: "r",
        segments: [{ clipId: clip.id, order: 0, sourceStartFrame: 200, sourceEndFrame: 100, displayText: "a", transcriptSegmentId: null }],
      })
    ).rejects.toThrow();
    expect(await prisma.roughCut.count()).toBe(0);
  });
});
