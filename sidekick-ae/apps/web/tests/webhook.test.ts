import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { verifyWebhook, WEBHOOK_HEADERS } from "@/lib/webhook";
import { makeKeyPair, resetDb, signedRequest } from "./helpers";

beforeEach(resetDb);

const now = new Date("2030-06-01T12:00:00Z");
const jobId = randomUUID();
const body = JSON.stringify({ event: "job.updated", jobId });

async function registerKey(kid: string, overrides: Partial<{ status: "CURRENT" | "PREVIOUS" | "REVOKED"; notBefore: Date; notAfter: Date | null; revokedAt: Date }> = {}) {
  const pair = makeKeyPair();
  await prisma.webhookSigningKey.create({
    data: { kid, publicKey: pair.publicKeyB64, notBefore: new Date("2030-01-01T00:00:00Z"), ...overrides },
  });
  return pair;
}

describe("verifyWebhook", () => {
  it("accepts a correctly signed request and records the delivery", async () => {
    const { privateKey } = await registerKey("k1");
    const result = await verifyWebhook({ ...signedRequest({ privateKey, kid: "k1", jobId, body, now }), bodyJobId: jobId });
    expect(result).toMatchObject({ ok: true, kid: "k1", jobId });
    expect(await prisma.webhookDelivery.count({ where: { jobId, kid: "k1" } })).toBe(1);
  });

  it("rejects an unknown kid", async () => {
    const { privateKey } = makeKeyPair();
    const result = await verifyWebhook(signedRequest({ privateKey, kid: "nope", jobId, body, now }));
    expect(result).toEqual({ ok: false, reason: "unknown_key" });
  });

  it("rejects a revoked key", async () => {
    const { privateKey } = await registerKey("k1", { status: "REVOKED", revokedAt: now });
    expect(await verifyWebhook(signedRequest({ privateKey, kid: "k1", jobId, body, now }))).toEqual({ ok: false, reason: "revoked_key" });
  });

  it("rejects a stale or future timestamp", async () => {
    const { privateKey } = await registerKey("k1");
    const old = signedRequest({ privateKey, kid: "k1", jobId, body, now: new Date(now.getTime() - 301_000) });
    expect(await verifyWebhook({ ...old, now })).toEqual({ ok: false, reason: "stale_timestamp" });
    const future = signedRequest({ privateKey, kid: "k1", jobId, body, now: new Date(now.getTime() + 301_000) });
    expect(await verifyWebhook({ ...future, now })).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("rejects a reused nonce", async () => {
    const { privateKey } = await registerKey("k1");
    const req = signedRequest({ privateKey, kid: "k1", jobId, body, now });
    expect((await verifyWebhook(req)).ok).toBe(true);
    expect(await verifyWebhook(req)).toEqual({ ok: false, reason: "replayed_nonce" });
  });

  it("rejects a body that was changed after signing", async () => {
    const { privateKey } = await registerKey("k1");
    const req = signedRequest({ privateKey, kid: "k1", jobId, body, now });
    const tampered = body.replace("job.updated", "job.deleted");
    expect(await verifyWebhook({ ...req, rawBody: tampered })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a signature made with a different key, a different path, or a different job id", async () => {
    await registerKey("k1");
    const other = makeKeyPair();
    expect(await verifyWebhook(signedRequest({ privateKey: other.privateKey, kid: "k1", jobId, body, now }))).toEqual({
      ok: false,
      reason: "bad_signature",
    });

    const { privateKey } = await registerKey("k2");
    const req = signedRequest({ privateKey, kid: "k2", jobId, body, now, path: "/api/other" });
    expect(await verifyWebhook({ ...req, path: "/api/webhooks/processor" })).toEqual({ ok: false, reason: "bad_signature" });

    const swapped = signedRequest({ privateKey, kid: "k2", jobId, body, now });
    swapped.headers.set(WEBHOOK_HEADERS.jobId, randomUUID());
    expect(await verifyWebhook(swapped)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects when the signed job id and the body job id disagree", async () => {
    const { privateKey } = await registerKey("k1");
    const req = signedRequest({ privateKey, kid: "k1", jobId, body, now });
    expect(await verifyWebhook({ ...req, bodyJobId: randomUUID() })).toEqual({ ok: false, reason: "job_mismatch" });
  });

  it("does not burn the nonce when a request is rejected", async () => {
    const { privateKey } = await registerKey("k1");
    const req = signedRequest({ privateKey, kid: "k1", jobId, body, now });
    await verifyWebhook({ ...req, rawBody: "tampered" });
    expect(await prisma.webhookDelivery.count()).toBe(0);
    expect((await verifyWebhook(req)).ok).toBe(true);
  });

  it("rejects missing headers", async () => {
    const { privateKey } = await registerKey("k1");
    const req = signedRequest({ privateKey, kid: "k1", jobId, body, now });
    req.headers.delete(WEBHOOK_HEADERS.signature);
    expect(await verifyWebhook(req)).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("accepts current and previous keys during rotation, then rejects the previous key after notAfter", async () => {
    const rotatedAt = new Date("2030-06-01T00:00:00Z");
    const overlapEnds = new Date("2030-06-02T00:00:00Z");
    const previous = await registerKey("2030-05", { status: "PREVIOUS", notAfter: overlapEnds });
    const current = await registerKey("2030-06", { status: "CURRENT", notBefore: rotatedAt });

    const during = new Date("2030-06-01T12:00:00Z");
    expect((await verifyWebhook(signedRequest({ privateKey: previous.privateKey, kid: "2030-05", jobId, body, now: during }))).ok).toBe(true);
    expect((await verifyWebhook(signedRequest({ privateKey: current.privateKey, kid: "2030-06", jobId, body, now: during }))).ok).toBe(true);

    const after = new Date("2030-06-02T00:00:01Z");
    expect(await verifyWebhook(signedRequest({ privateKey: previous.privateKey, kid: "2030-05", jobId, body, now: after }))).toEqual({
      ok: false,
      reason: "key_not_valid_now",
    });
    expect((await verifyWebhook(signedRequest({ privateKey: current.privateKey, kid: "2030-06", jobId, body, now: after }))).ok).toBe(true);

    const beforeRotation = new Date("2030-05-31T23:00:00Z");
    expect(
      await verifyWebhook(signedRequest({ privateKey: current.privateKey, kid: "2030-06", jobId, body, now: beforeRotation }))
    ).toEqual({ ok: false, reason: "key_not_valid_now" });
  });
});
