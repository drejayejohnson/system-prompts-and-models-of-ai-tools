import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { expireStaleRows, softDeleteProject, PROJECT_PURGE_GRACE_MS } from "@/lib/cleanup";
import { estimateCostUsd, loadPricing, recordUsage } from "@/lib/usage";
import { makeClip, makeProject, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

describe("usage events", () => {
  it("records Whisper seconds with a cost snapshot", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const event = await recordUsage({
      userId: user.id, projectId: project.id, type: "WHISPER_TRANSCRIPTION", provider: "openai", model: "whisper-1", transcribedSeconds: 600,
    });
    expect(event.transcribedSeconds?.toNumber()).toBe(600);
    expect(event.estimatedCostUsdDecimal.toNumber()).toBe(0.06);
    expect(event.metadataJson).toMatchObject({ priced: true });
  });

  it("records Claude tokens, priced only when a price is configured for the model", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const event = await recordUsage({
      userId: user.id, projectId: project.id, type: "CLAUDE_ROUGHCUT", provider: "anthropic", model: "some-model", inputTokens: 40_000, outputTokens: 2_000,
    });
    expect(event.inputTokens).toBe(40_000);
    expect(event.outputTokens).toBe(2_000);
    expect(event.estimatedCostUsdDecimal.toNumber()).toBe(0);
    expect(event.metadataJson).toMatchObject({ priced: false });

    const pricing = loadPricing({ USAGE_PRICING_JSON: JSON.stringify({ "some-model": { inputPerMTokUsd: 2, outputPerMTokUsd: 10 } }) });
    const { costUsd, priced } = estimateCostUsd({ model: "some-model", inputTokens: 40_000, outputTokens: 2_000 }, pricing);
    expect(priced).toBe(true);
    expect(costUsd.toNumber()).toBe(0.1);
  });
});

describe("cleanup bookkeeping", () => {
  it("expires overdue upload sessions and TTL'd assets but never active project media", async () => {
    const project = await makeProject();
    const { clip, asset: original } = await makeClip(project.id);
    const now = new Date("2030-01-02T00:00:00Z");
    const past = new Date("2030-01-01T00:00:00Z");
    const future = new Date("2030-01-03T00:00:00Z");
    const session = (idempotencyKey: string, expiresAt: Date, status: "PENDING" | "COMPLETED" = "PENDING") =>
      prisma.uploadSession.create({
        data: { projectId: project.id, idempotencyKey, filename: "a.mp4", contentType: "video/mp4", sizeBytes: 1n, s3Key: randomUUID(), expiresAt, status },
      });
    const asset = (kind: "TEMP_UPLOAD" | "NORMALIZED_CFR" | "EXPORT", expiresAt: Date | null) =>
      prisma.mediaAsset.create({
        data: { projectId: project.id, clipId: clip.id, kind, status: "READY", bucket: "b", s3Key: randomUUID(), filename: "f", contentType: "video/mp4", expiresAt },
      });

    const overdue = await session("overdue", past);
    const fresh = await session("fresh", future);
    const completed = await session("completed", past, "COMPLETED");
    const tempOverdue = await asset("TEMP_UPLOAD", past);
    const exportFresh = await asset("EXPORT", future);
    const normalized = await asset("NORMALIZED_CFR", null);

    const result = await expireStaleRows(now);
    expect(result).toMatchObject({ expiredUploadSessions: 1, expiredAssets: 1 });

    const status = async (id: string) => (await prisma.mediaAsset.findUniqueOrThrow({ where: { id } })).status;
    expect((await prisma.uploadSession.findUniqueOrThrow({ where: { id: overdue.id } })).status).toBe("EXPIRED");
    expect((await prisma.uploadSession.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("PENDING");
    expect((await prisma.uploadSession.findUniqueOrThrow({ where: { id: completed.id } })).status).toBe("COMPLETED");
    expect(await status(tempOverdue.id)).toBe("EXPIRED");
    expect(await status(exportFresh.id)).toBe("READY");
    expect(await status(normalized.id)).toBe("READY");
    expect(await status(original.id)).toBe("READY");
  });

  it("soft-deletes a project and schedules the purge after the grace period", async () => {
    const project = await makeProject();
    await makeClip(project.id);
    const now = new Date("2030-01-01T00:00:00Z");
    const deleted = await softDeleteProject(project.id, now);
    expect(deleted.status).toBe("DELETED");
    expect(deleted.deletedAt).toEqual(now);
    expect(deleted.purgeAfter?.getTime()).toBe(now.getTime() + PROJECT_PURGE_GRACE_MS);
    expect(await prisma.clip.count({ where: { projectId: project.id } })).toBe(1);
  });
});
