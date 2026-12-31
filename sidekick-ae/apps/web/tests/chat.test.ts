import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { buildTranscriptContext, ChatError, INSTRUCTIONS, resolveSelections, runChatTurn } from "@/lib/chat";
import type { ModelFailure, ModelOutput, ModelRequest, ModelTurn, RoughCutModel } from "@/lib/claude";
import { reconcileStaleJobs } from "@/lib/jobs";
import { makeClip, makeProject, resetDb } from "./helpers";

beforeEach(resetDb);

const USAGE = { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 0 };

/** A model that plays back scripted answers and records what it was asked. */
function scripted(...answers: (ModelOutput | ModelFailure | ((r: ModelRequest) => Promise<ModelOutput> | ModelOutput))[]) {
  const requests: ModelRequest[] = [];
  const model: RoughCutModel = {
    model: "claude-opus-5-6",
    async generate(request): Promise<ModelTurn> {
      requests.push({ ...request, messages: request.messages.map((m) => ({ ...m })) });
      const next = answers.shift();
      if (next === undefined) throw new Error("model called more often than scripted");
      if (typeof next === "string") return { ok: false, failure: next, usage: USAGE, model: "claude-opus-5-6" };
      return { ok: true, output: typeof next === "function" ? await next(request) : next, usage: USAGE, model: "claude-opus-5-6" };
    },
  };
  return { model, requests };
}

/** A transcribed 30 fps clip whose segments are `lines`, two seconds each, back to back. */
async function transcribedClip(projectId: string, lines: string[], filename = "interview.mp4") {
  const { clip, asset } = await makeClip(projectId, { durationFrames: lines.length * 60 });
  await prisma.clip.update({ where: { id: clip.id }, data: { fpsNum: 30, fpsDen: 1 } });
  await prisma.mediaAsset.update({ where: { id: asset.id }, data: { filename } });
  const transcript = await prisma.transcript.create({
    data: { clipId: clip.id, model: "whisper-1", transcriptSampleRate: 16000, rawJson: {}, plainText: lines.join(" ") },
  });
  await prisma.transcriptSegment.createMany({
    data: lines.map((text, i) => ({
      transcriptId: transcript.id, clipId: clip.id, segmentIndex: i,
      startSample: i * 32000, endSample: (i + 1) * 32000, startFrame: i * 60, endFrame: (i + 1) * 60,
      startSecDecimal: i * 2, endSecDecimal: (i + 1) * 2, text,
    })),
  });
  return clip;
}

const LINES = ["So, tell me how it started.", "I was broke.", "Um, sorry, can I start again?", "I was broke and I had one idea.", "That idea became the company."];
const cutOf = (...selections: [string, number, number][]) => ({
  rationale: "Open on the stakes, end on the payoff.",
  selections: selections.map(([clip, firstSegment, lastSegment]) => ({ clip, firstSegment, lastSegment })),
});
const send = (projectId: string, userId: string, message: string, model: RoughCutModel) => runChatTurn({ projectId, userId, message, model });
async function failure(promise: Promise<unknown>): Promise<ChatError> {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(ChatError);
  return err as ChatError;
}

describe("transcript context", () => {
  it("shows each transcribed A-roll clip with numbered, timed segments, and nothing else", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES, "founder.mp4");
    await makeClip(project.id, { status: "TRANSCRIBING" }); // C2, not ready
    await makeClip(project.id, { role: "BROLL" });
    await transcribedClip(project.id, ["Second   interview,\nfirst line."], "cofounder.mp4"); // C3

    const context = await buildTranscriptContext(project.id);
    expect([...context.clips.keys()]).toEqual(["C1", "C3"]);
    expect(context.text).toBe(
      "# Transcripts\n\n## C1: founder.mp4 (00:00:10 long)\n" +
        "[0] 00:00:00 (2.0s) So, tell me how it started.\n[1] 00:00:02 (2.0s) I was broke.\n" +
        "[2] 00:00:04 (2.0s) Um, sorry, can I start again?\n[3] 00:00:06 (2.0s) I was broke and I had one idea.\n" +
        "[4] 00:00:08 (2.0s) That idea became the company.\n\n" +
        "## C3: cofounder.mp4 (00:00:02 long)\n[0] 00:00:00 (2.0s) Second interview, first line."
    );
    expect((await buildTranscriptContext(project.id)).text).toBe(context.text); // stable, so it caches
  });

  it("turns selections into frame ranges and explains what is wrong with bad ones", async () => {
    const project = await makeProject();
    const clip = await transcribedClip(project.id, LINES);
    const context = await buildTranscriptContext(project.id);

    const good = resolveSelections(cutOf(["c1", 3, 4], ["C1", 1, 1]), context);
    expect(good).toEqual({
      ok: true,
      proposal: {
        rationale: "Open on the stakes, end on the payoff.",
        segments: [
          { clipId: clip.id, sourceStartFrame: 180, sourceEndFrame: 300, text: "I was broke and I had one idea. That idea became the company." },
          { clipId: clip.id, sourceStartFrame: 60, sourceEndFrame: 120, text: "I was broke." },
        ],
      },
    });

    const bad = resolveSelections(cutOf(["C9", 0, 0], ["C1", 4, 3], ["C1", 0, 99], ["C1", -1, 2]), context);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toEqual([
        'selection 1: there is no clip "C9"; the clips are C1',
        "selection 2: lastSegment 3 is before firstSegment 4",
        "selection 3: C1 has no segment 99",
        "selection 4: C1 has no segment -1",
      ]);
    }
    expect(resolveSelections({ rationale: "r", selections: [] }, context).ok).toBe(false);
  });
});

describe("runChatTurn", () => {
  it("saves the proposed cut as the active version and records the turn", async () => {
    const project = await makeProject();
    const clip = await transcribedClip(project.id, LINES);
    const { model, requests } = scripted({ reply: "Here's a 6 second cut that opens on the stakes.", cut: cutOf(["C1", 3, 4], ["C1", 1, 1]) });

    const result = await send(project.id, project.userId, "  Make a short cut about how it started  ", model);

    expect(result.message).toMatchObject({ role: "ASSISTANT", content: "Here's a 6 second cut that opens on the stakes.", roughCutId: result.roughCut!.id });
    expect(result.roughCut).toMatchObject({ version: 1, status: "READY", durationSeconds: 6, prompt: "Make a short cut about how it started", rationale: "Open on the stakes, end on the payoff." });
    expect(result.roughCut!.segments.map((s) => [s.order, s.clipId, s.sourceStartFrame, s.sourceEndFrame, s.displayText])).toEqual([
      [0, clip.id, 180, 300, "I was broke and I had one idea. That idea became the company."],
      [1, clip.id, 60, 120, "I was broke."],
    ]);
    expect(result.roughCut!.segments.every((s) => s.transcriptSegmentId !== null)).toBe(true);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).activeRoughCutId).toBe(result.roughCut!.id);

    const messages = await prisma.chatMessage.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" } });
    expect(messages.map((m) => [m.role, m.content, m.roughCutId])).toEqual([
      ["USER", "Make a short cut about how it started", null],
      ["ASSISTANT", "Here's a 6 second cut that opens on the stakes.", result.roughCut!.id],
    ]);

    const job = await prisma.processingJob.findUniqueOrThrow({ where: { id: result.jobId } });
    expect(job).toMatchObject({ type: "GENERATE_ROUGHCUT", status: "SUCCEEDED", attempts: 1, roughCutId: result.roughCut!.id, lockedAt: null });
    expect(job.outputJson).toEqual({ roughCutId: result.roughCut!.id, segmentCount: 2, inputTokens: 1000, outputTokens: 50 });
    expect(job.inputJson).toMatchObject({ prompt: "Make a short cut about how it started", model: "claude-opus-5-6", userMessageId: result.userMessage.id });

    const usage = await prisma.usageEvent.findMany({ where: { projectId: project.id } });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ type: "CLAUDE_ROUGHCUT", provider: "anthropic", model: "claude-opus-5-6", userId: project.userId, jobId: job.id, inputTokens: 1000, outputTokens: 50 });
    expect(usage[0].metadataJson).toMatchObject({ calls: 1, cacheReadTokens: 800 });

    expect(requests).toHaveLength(1);
    expect(requests[0].instructions).toBe(INSTRUCTIONS);
    expect(requests[0].transcript).toContain("[3] 00:00:06 (2.0s) I was broke and I had one idea.");
    expect(requests[0].messages).toEqual([{ role: "user", content: "Make a short cut about how it started" }]);
  });

  it("gives a follow-up the conversation so far and the current cut, with the same transcript prefix", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model, requests } = scripted(
      { reply: "First cut.", cut: cutOf(["C1", 3, 4], ["C1", 1, 1]) },
      { reply: "Dropped the repeat.", cut: cutOf(["C1", 3, 4]) }
    );
    await send(project.id, project.userId, "Make a cut", model);
    const second = await send(project.id, project.userId, "Lose the last line", model);

    expect(second.roughCut).toMatchObject({ version: 2, durationSeconds: 4 });
    expect(requests[1].transcript).toBe(requests[0].transcript);
    expect(requests[1].messages).toEqual([
      { role: "user", content: "Make a cut" },
      { role: "assistant", content: "First cut." },
      {
        role: "user",
        content:
          "Current cut (version 1, about 6 seconds):\n" +
          "1. C1 [3–4] I was broke and I had one idea. That idea became the company.\n2. C1 [1–1] I was broke.\n\nLose the last line",
      },
    ]);
    expect(await prisma.roughCut.count({ where: { projectId: project.id } })).toBe(2);
  });

  it("answers a question without making a cut", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model } = scripted({ reply: "They restart once, around six seconds in.", cut: null });

    const result = await send(project.id, project.userId, "Any false starts?", model);

    expect(result.roughCut).toBeNull();
    expect(result.message).toMatchObject({ content: "They restart once, around six seconds in.", roughCutId: null });
    expect(await prisma.roughCut.count()).toBe(0);
    const job = await prisma.processingJob.findUniqueOrThrow({ where: { id: result.jobId } });
    expect(job.status).toBe("SUCCEEDED");
    expect(job.outputJson).toMatchObject({ roughCutId: null, segmentCount: 0 });
  });

  it("lets the model correct a cut that does not match the footage, once", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model, requests } = scripted(
      { reply: "Cut.", cut: cutOf(["C1", 3, 9], ["C2", 0, 0]) },
      { reply: "Fixed cut.", cut: cutOf(["C1", 3, 4]) }
    );
    const result = await send(project.id, project.userId, "Make a cut", model);

    expect(result.message.content).toBe("Fixed cut.");
    expect(result.roughCut!.segments).toHaveLength(1);
    expect(requests[1].messages.slice(1)).toEqual([
      { role: "assistant", content: JSON.stringify({ reply: "Cut.", cut: cutOf(["C1", 3, 9], ["C2", 0, 0]) }) },
      {
        role: "user",
        content:
          'That cut does not match the transcripts, so it was not saved:\n- selection 1: C1 has no segment 9\n- selection 2: there is no clip "C2"; the clips are C1\n\nReturn the corrected answer in full.',
      },
    ]);
    const usage = await prisma.usageEvent.findFirstOrThrow();
    expect(usage).toMatchObject({ inputTokens: 2000, outputTokens: 100 }); // both calls are paid for
    expect(await prisma.chatMessage.count()).toBe(2); // the correction is not part of the conversation
  });

  it("gives up after repeated bad cuts and leaves nothing behind but the failed job and its cost", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const bad = { reply: "Cut.", cut: cutOf(["C1", 0, 99]) };
    const { model, requests } = scripted(bad, bad, bad);

    const err = await failure(send(project.id, project.userId, "Make a cut", model));
    expect([err.status, err.code]).toEqual([502, "bad_output"]);
    expect(requests).toHaveLength(3);
    expect(await prisma.chatMessage.count()).toBe(0);
    expect(await prisma.roughCut.count()).toBe(0);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).activeRoughCutId).toBeNull();
    const job = await prisma.processingJob.findFirstOrThrow();
    expect(job).toMatchObject({ status: "FAILED", error: "model did not produce a valid cut" });
    const usage = await prisma.usageEvent.findFirstOrThrow();
    expect(usage).toMatchObject({ inputTokens: 3000, outputTokens: 150 });
    expect(usage.metadataJson).toMatchObject({ failed: true, calls: 3 });

    // The project is free for the next message straight away.
    const retry = scripted({ reply: "Cut.", cut: cutOf(["C1", 1, 1]) });
    expect((await send(project.id, project.userId, "Make a cut", retry.model)).roughCut!.version).toBe(1);
  });

  it.each([
    ["refused", 422, 1],
    ["not_configured", 503, 1],
    ["busy", 503, 1],
    ["unavailable", 502, 1],
    ["truncated", 502, 1],
  ] as const)("reports a %s model call as HTTP %i without retrying", async (kind, status, calls) => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model, requests } = scripted(kind);
    const err = await failure(send(project.id, project.userId, "Make a cut", model));
    expect([err.status, err.code]).toEqual([status, kind]);
    expect(requests).toHaveLength(calls);
    expect(err.message).not.toMatch(/anthropic|claude|api key/i);
    expect((await prisma.processingJob.findFirstOrThrow()).status).toBe("FAILED");
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it("resends once when the reply was unusable", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model, requests } = scripted("bad_output", { reply: "Cut.", cut: cutOf(["C1", 1, 1]) });
    const result = await send(project.id, project.userId, "Make a cut", model);
    expect(result.roughCut!.version).toBe(1);
    expect(requests[1].messages).toEqual(requests[0].messages);
  });

  it("allows one generation per project at a time", async () => {
    const project = await makeProject();
    const other = await makeProject();
    await transcribedClip(project.id, LINES);
    await transcribedClip(other.id, LINES);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = scripted(async () => {
      await gate;
      return { reply: "Cut.", cut: cutOf(["C1", 1, 1]) };
    });
    const first = send(project.id, project.userId, "Make a cut", slow.model);
    await expect.poll(() => slow.requests.length).toBe(1);

    const err = await failure(send(project.id, project.userId, "And another", scripted().model));
    expect([err.status, err.code]).toEqual([409, "generation_in_progress"]);
    // Another project is not held up.
    const elsewhere = await send(other.id, other.userId, "Make a cut", scripted({ reply: "Cut.", cut: cutOf(["C1", 1, 1]) }).model);
    expect(elsewhere.roughCut!.version).toBe(1);

    release();
    expect((await first).roughCut!.version).toBe(1);
    expect((await prisma.chatMessage.findMany({ where: { projectId: project.id } })).map((m) => m.content).sort()).toEqual(["Cut.", "Make a cut"]);
  });

  it("saves nothing when the job was timed out before the answer arrived", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    const { model } = scripted(async () => {
      await reconcileStaleJobs(new Date(Date.now() + 60 * 60 * 1000)); // an hour passes
      return { reply: "Cut.", cut: cutOf(["C1", 1, 1]) };
    });
    const err = await failure(send(project.id, project.userId, "Make a cut", model));
    expect([err.status, err.code]).toEqual([504, "timed_out"]);
    expect(await prisma.roughCut.count()).toBe(0);
    expect(await prisma.chatMessage.count()).toBe(0);
    expect((await prisma.processingJob.findFirstOrThrow()).error).toMatch(/deadline/);
  });

  it("does not start a call it has no time left to finish", async () => {
    const project = await makeProject();
    await transcribedClip(project.id, LINES);
    let clock = 0;
    const { model, requests } = scripted(() => {
      clock += 260_000; // the first call used almost the whole budget
      return { reply: "Cut.", cut: cutOf(["C1", 0, 99]) };
    });
    const err = await failure(runChatTurn({ projectId: project.id, userId: project.userId, message: "Make a cut", model, now: () => clock }));
    expect(err.code).toBe("bad_output");
    expect(requests).toHaveLength(1);
    expect(requests[0].timeoutMs).toBe(135_000);
  });

  it("refuses to cut footage that changed while the model was thinking", async () => {
    const project = await makeProject();
    const clip = await transcribedClip(project.id, LINES);
    const { model } = scripted(async () => {
      await prisma.clip.update({ where: { id: clip.id }, data: { status: "ERROR" } });
      return { reply: "Cut.", cut: cutOf(["C1", 1, 1]) };
    });
    const err = await failure(send(project.id, project.userId, "Make a cut", model));
    expect([err.status, err.code]).toEqual([409, "footage_changed"]);
    expect(await prisma.roughCut.count()).toBe(0);
  });

  it("asks for transcripts first, and rejects empty or oversized messages, without calling the model", async () => {
    const project = await makeProject();
    await makeClip(project.id, { status: "INGESTED" });
    const { model, requests } = scripted();
    expect((await failure(send(project.id, project.userId, "Make a cut", model))).code).toBe("no_transcripts");
    await transcribedClip(project.id, LINES);
    expect((await failure(send(project.id, project.userId, "   ", model))).code).toBe("empty_message");
    expect((await failure(send(project.id, project.userId, "x".repeat(4001), model))).code).toBe("message_too_long");
    expect(requests).toHaveLength(0);
    expect(await prisma.processingJob.count()).toBe(0);
  });

  it("never lets the model reach another project's footage", async () => {
    const mine = await makeProject();
    const theirs = await makeProject();
    await transcribedClip(mine.id, ["My line."]);
    await transcribedClip(theirs.id, ["Their secret line."]);
    const { model, requests } = scripted({ reply: "Cut.", cut: cutOf(["C1", 0, 0]) });
    const result = await send(mine.id, mine.userId, "Make a cut", model);
    expect(requests[0].transcript).not.toContain("secret");
    expect(result.roughCut!.segments[0].displayText).toBe("My line.");
  });
});
