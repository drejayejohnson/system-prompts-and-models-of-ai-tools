import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  ActiveJobConflictError,
  claimJob,
  completeJob,
  createJob,
  failJob,
  heartbeatJob,
  reconcileStaleJobs,
  syncJobOutcome,
} from "@/lib/jobs";
import { ingestInput, makeClip, makeProject, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

function roughCutJob(projectId: string, userMessageId: string) {
  return createJob({
    type: "GENERATE_ROUGHCUT",
    projectId,
    input: { prompt: "two minute highlight", model: "test-model", userMessageId },
  });
}

describe("job concurrency guards", () => {
  it("allows exactly one active rough-cut generation per project under concurrent requests", async () => {
    const project = await makeProject();
    const msg = await prisma.chatMessage.create({ data: { projectId: project.id, role: "USER", content: "hi" } });

    const results = await Promise.allSettled(Array.from({ length: 8 }, () => roughCutJob(project.id, msg.id)));
    const ok = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ActiveJobConflictError);
    expect(await prisma.processingJob.count({ where: { projectId: project.id } })).toBe(1);
  });

  it("frees the slot once the active generation finishes, and does not block other projects", async () => {
    const a = await makeProject();
    const b = await makeProject();
    const msgA = await prisma.chatMessage.create({ data: { projectId: a.id, role: "USER", content: "hi" } });
    const msgB = await prisma.chatMessage.create({ data: { projectId: b.id, role: "USER", content: "hi" } });

    const first = await roughCutJob(a.id, msgA.id);
    await expect(roughCutJob(b.id, msgB.id)).resolves.toBeTruthy();
    await expect(roughCutJob(a.id, msgA.id)).rejects.toBeInstanceOf(ActiveJobConflictError);

    await claimJob(first.id);
    await failJob(first.id, "model error");
    await expect(roughCutJob(a.id, msgA.id)).resolves.toBeTruthy();
  });

  it("allows one active job per clip and type", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const args = { type: "INGEST" as const, projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) };
    await createJob(args);
    await expect(createJob(args)).rejects.toBeInstanceOf(ActiveJobConflictError);
  });

  it("rejects a second active export of the same rough cut and format, but allows the other format", async () => {
    const project = await makeProject();
    const cut = await prisma.roughCut.create({ data: { projectId: project.id, version: 1, status: "READY" } });
    const base = { projectId: project.id, roughCutId: cut.id, filename: "x" };

    const first = await prisma.export.create({ data: { ...base, format: "FCPXML_1_14" } });
    await expect(prisma.export.create({ data: { ...base, format: "FCPXML_1_14" } })).rejects.toMatchObject({ code: "P2002" });
    await expect(prisma.export.create({ data: { ...base, format: "EDL_CMX3600" } })).resolves.toBeTruthy();

    await prisma.export.update({ where: { id: first.id }, data: { status: "READY" } });
    await expect(prisma.export.create({ data: { ...base, format: "FCPXML_1_14" } })).resolves.toBeTruthy();
  });

  it("rejects job input that does not match the contract for its type", async () => {
    const project = await makeProject();
    await expect(
      createJob({ type: "INGEST", projectId: project.id, input: { clipId: "not-a-uuid" } as never })
    ).rejects.toThrow();
  });
});

describe("job lifecycle", () => {
  it("lets only one caller claim a pending job", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) });

    const claims = await Promise.all(Array.from({ length: 6 }, () => claimJob(job.id)));
    expect(claims.filter(Boolean)).toHaveLength(1);

    const row = await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("PROCESSING");
    expect(row.attempts).toBe(1);
    expect(row.lockedAt).not.toBeNull();
    expect(await heartbeatJob(job.id)).toBe(true);
  });

  it("restarts the deadline from the claim using the job's own runtime budget", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) });
    const claimedAt = new Date("2030-01-01T00:00:00Z");
    const claimed = await claimJob(job.id, claimedAt);
    expect(claimed!.staleAfter.getTime()).toBe(claimedAt.getTime() + job.maxRuntimeSeconds * 1000);
  });

  it("scales the transcription runtime budget with clip duration", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "TRANSCRIBING" });
    const job = await createJob({
      type: "TRANSCRIBE",
      projectId: project.id,
      clipId: clip.id,
      clipDurationSeconds: 90 * 60,
      input: { ...ingestInput(clip.id, asset.id), model: "whisper-1" },
    });
    expect(job.maxRuntimeSeconds).toBe(90 * 60 * 1.5);
  });
});

describe("reconciliation", () => {
  it("fails jobs past staleAfter, releases their locks, and leaves live jobs alone", async () => {
    const project = await makeProject();
    const a = await makeClip(project.id, { status: "TRANSCRIBING" });
    const b = await makeClip(project.id, { status: "TRANSCRIBING" });
    const t0 = new Date("2030-01-01T00:00:00Z");
    const mk = (c: typeof a) =>
      createJob({
        type: "TRANSCRIBE",
        projectId: project.id,
        clipId: c.clip.id,
        now: t0,
        input: { ...ingestInput(c.clip.id, c.asset.id), model: "whisper-1" },
      });
    const stuck = await mk(a);
    const live = await mk(b);
    await claimJob(stuck.id, t0);
    await claimJob(live.id, new Date(t0.getTime() + 9 * 60 * 1000));

    // 10 min budget: `stuck` is 11 minutes in, `live` only 2.
    const failed = await reconcileStaleJobs(new Date(t0.getTime() + 11 * 60 * 1000));
    expect(failed).toEqual([stuck.id]);

    const stuckRow = await prisma.processingJob.findUniqueOrThrow({ where: { id: stuck.id } });
    expect(stuckRow.status).toBe("FAILED");
    expect(stuckRow.lockedAt).toBeNull();
    expect(stuckRow.finishedAt).not.toBeNull();
    expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: live.id } })).status).toBe("PROCESSING");

    // The outcome is rolled up, and the clip's slot is free for a retry.
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: a.clip.id } })).status).toBe("ERROR");
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: b.clip.id } })).status).toBe("TRANSCRIBING");
    await expect(mk(a)).resolves.toBeTruthy();
  });

  it("fails a job nobody ever claimed once its queue grace and budget run out", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const t0 = new Date("2030-01-01T00:00:00Z");
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, now: t0, input: ingestInput(clip.id, asset.id) });

    expect(await reconcileStaleJobs(new Date(t0.getTime() + 24 * 60 * 1000))).toEqual([]);
    expect(await reconcileStaleJobs(new Date(t0.getTime() + 26 * 60 * 1000))).toEqual([job.id]);
  });
});

describe("syncJobOutcome", () => {
  it("marks a clip transcribed and the project ready when transcription succeeds", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "TRANSCRIBING" });
    const job = await createJob({
      type: "TRANSCRIBE",
      projectId: project.id,
      clipId: clip.id,
      input: { ...ingestInput(clip.id, asset.id), model: "whisper-1" },
    });
    await claimJob(job.id);
    await completeJob(job.id, { ok: true });
    await syncJobOutcome(job.id);
    await syncJobOutcome(job.id); // idempotent

    expect((await prisma.clip.findUniqueOrThrow({ where: { id: clip.id } })).status).toBe("TRANSCRIBED");
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe("READY");
  });

  it("queues CFR normalization after ingest when the clip is variable frame rate", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING", isVfr: true });
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) });
    await claimJob(job.id);
    await completeJob(job.id, {});
    await syncJobOutcome(job.id);
    await syncJobOutcome(job.id);

    expect((await prisma.clip.findUniqueOrThrow({ where: { id: clip.id } })).status).toBe("INGESTED");
    const normalize = await prisma.processingJob.findMany({ where: { clipId: clip.id, type: "NORMALIZE_CFR" } });
    expect(normalize).toHaveLength(1);
    expect(normalize[0].inputJson).toMatchObject({ targetFpsNum: 30000, targetFpsDen: 1001 });
  });

  it("quarantines the clip and its media when ingest reports unsafe media", async () => {
    const project = await makeProject();
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) });
    await claimJob(job.id);
    await failJob(job.id, "probe timed out", { quarantined: true, reason: "ffprobe exceeded 60s" });
    await syncJobOutcome(job.id);

    expect((await prisma.clip.findUniqueOrThrow({ where: { id: clip.id } })).status).toBe("QUARANTINED");
    const a = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(a.status).toBe("QUARANTINED");
    expect(a.quarantinedAt).not.toBeNull();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe("ERROR");
  });

  it("does nothing for a job that is still running", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { clip, asset } = await makeClip(project.id, { status: "INGESTING" });
    const job = await createJob({ type: "INGEST", projectId: project.id, clipId: clip.id, input: ingestInput(clip.id, asset.id) });
    await syncJobOutcome(job.id);
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: clip.id } })).status).toBe("INGESTING");
  });
});

describe("lost webhooks", () => {
  const transcribeJob = async (projectId: string, c: Awaited<ReturnType<typeof makeClip>>) =>
    createJob({
      type: "TRANSCRIBE",
      projectId,
      clipId: c.clip.id,
      input: { ...ingestInput(c.clip.id, c.asset.id), model: "whisper-1" },
    });
  const output = { transcriptId: "0b0f7d0e-3d0a-4b61-9d57-4c1c8a1f2f10", segmentCount: 4, wordCount: 30, transcribedSeconds: 120 };

  it("rolls up a finished job nobody was told about, and records Whisper usage once", async () => {
    const { syncUnsyncedJobs } = await import("@/lib/jobs");
    const project = await makeProject();
    const c = await makeClip(project.id, { status: "TRANSCRIBING" });
    const job = await transcribeJob(project.id, c);
    await claimJob(job.id);
    await completeJob(job.id, output);

    expect(await syncUnsyncedJobs()).toEqual([job.id]);
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: c.clip.id } })).status).toBe("TRANSCRIBED");
    expect(await syncUnsyncedJobs()).toEqual([]);
    await syncJobOutcome(job.id); // late webhook after all

    const usage = await prisma.usageEvent.findMany({ where: { jobId: job.id } });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ type: "WHISPER_TRANSCRIPTION", model: "whisper-1", userId: project.userId });
    expect(usage[0].transcribedSeconds?.toNumber()).toBe(120);
    expect(usage[0].estimatedCostUsdDecimal.toNumber()).toBe(0.012);
  });

  it("ignores an old failure while a retry of the same clip is still running", async () => {
    const { syncUnsyncedJobs } = await import("@/lib/jobs");
    const project = await makeProject();
    const c = await makeClip(project.id, { status: "TRANSCRIBING" });
    const first = await transcribeJob(project.id, c);
    await claimJob(first.id);
    await failJob(first.id, "network");
    await transcribeJob(project.id, c); // retry, still pending

    expect(await syncUnsyncedJobs()).toEqual([]);
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: c.clip.id } })).status).toBe("TRANSCRIBING");
  });

  it("marks a clip failed when its conversion failed unnoticed, without restarting it", async () => {
    const { syncUnsyncedJobs } = await import("@/lib/jobs");
    const project = await makeProject();
    const c = await makeClip(project.id, { status: "INGESTING", isVfr: true });
    const ingest = await createJob({ type: "INGEST", projectId: project.id, clipId: c.clip.id, input: ingestInput(c.clip.id, c.asset.id) });
    await claimJob(ingest.id);
    await completeJob(ingest.id, {});
    await syncJobOutcome(ingest.id);
    const normalize = await prisma.processingJob.findFirstOrThrow({ where: { clipId: c.clip.id, type: "NORMALIZE_CFR" } });
    await claimJob(normalize.id);
    await failJob(normalize.id, "encoder failed");

    expect(await syncUnsyncedJobs()).toEqual([normalize.id]);
    expect((await prisma.clip.findUniqueOrThrow({ where: { id: c.clip.id } })).status).toBe("ERROR");
    await syncJobOutcome(ingest.id); // duplicate ingest notification
    expect(await prisma.processingJob.count({ where: { clipId: c.clip.id, type: "NORMALIZE_CFR" } })).toBe(1);
  });
});
