import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { verifyWebhook } from "@/lib/webhook";
import { resetDb } from "./helpers";

beforeEach(resetDb);

const script = path.resolve(__dirname, "../../processor/scripts/sign_webhook.py");

describe("processor (Python) signature verified by Next.js (TypeScript)", () => {
  it("accepts a webhook signed by the Python signer and rejects it once the body changes", async () => {
    const jobId = randomUUID();
    const body = JSON.stringify({ event: "job.updated", jobId, note: "ünïcode ✓" });
    const now = new Date();
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const privateKey = randomBytes(32).toString("base64url");

    const out = execFileSync("python3", [script, privateKey, "py-key", jobId, "post", "/api/webhooks/processor", timestamp], {
      input: body,
    });
    const signed = JSON.parse(out.toString()) as { headers: Record<string, string>; publicKey: string };
    await prisma.webhookSigningKey.create({
      data: { kid: "py-key", publicKey: signed.publicKey, notBefore: new Date(now.getTime() - 1000) },
    });

    const req = { method: "POST", path: "/api/webhooks/processor", headers: new Headers(signed.headers), now };
    expect(await verifyWebhook({ ...req, rawBody: body + " " })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyWebhook({ ...req, rawBody: body, bodyJobId: jobId })).toMatchObject({ ok: true, jobId });
  });
});
