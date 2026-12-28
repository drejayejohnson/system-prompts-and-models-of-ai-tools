/**
 * Processor → Next.js webhook verification (Ed25519).
 *
 * The processor signs this exact UTF-8 string, fields joined by "\n":
 *
 *   v1
 *   <kid>
 *   <timestamp: unix seconds>
 *   <nonce>
 *   <jobId>
 *   <METHOD, upper case>
 *   <path, e.g. /api/webhooks/processor>
 *   <sha256 of the raw request body, lower-case hex>
 *
 * and sends the fields in the X-Sidekick-* headers below. The signature is
 * base64url. Public keys live in WebhookSigningKey; the private key never
 * leaves the processor.
 */
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { prisma } from "./prisma";
import { isUniqueViolation } from "./jobs";

export const WEBHOOK_HEADERS = {
  kid: "x-sidekick-key-id",
  timestamp: "x-sidekick-timestamp",
  nonce: "x-sidekick-nonce",
  jobId: "x-sidekick-job-id",
  signature: "x-sidekick-signature",
} as const;

export const WEBHOOK_MAX_SKEW_SECONDS = 300;

export type WebhookRejection =
  | "missing_headers"
  | "malformed"
  | "stale_timestamp"
  | "unknown_key"
  | "revoked_key"
  | "key_not_valid_now"
  | "bad_signature"
  | "job_mismatch"
  | "replayed_nonce";

export type WebhookVerification =
  | { ok: true; kid: string; jobId: string; nonce: string }
  | { ok: false; reason: WebhookRejection };

export function canonicalWebhookString(p: {
  kid: string;
  timestamp: string;
  nonce: string;
  jobId: string;
  method: string;
  path: string;
  body: string | Buffer;
}): string {
  const bodyHash = createHash("sha256").update(p.body).digest("hex");
  return ["v1", p.kid, p.timestamp, p.nonce, p.jobId, p.method.toUpperCase(), p.path, bodyHash].join("\n");
}

// DER prefix that turns a raw 32-byte Ed25519 public key into SPKI.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function publicKeyFromRaw(base64url: string) {
  const raw = Buffer.from(base64url, "base64url");
  if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verify a signed webhook and record its nonce. Returns ok only if every check
 * passes; the nonce is consumed last so a rejected request cannot burn one.
 */
export async function verifyWebhook(req: {
  method: string;
  path: string;
  headers: { get(name: string): string | null };
  rawBody: string;
  /** jobId parsed from the body, if any. Must match the signed header. */
  bodyJobId?: string;
  now?: Date;
}): Promise<WebhookVerification> {
  const now = req.now ?? new Date();
  const kid = req.headers.get(WEBHOOK_HEADERS.kid);
  const timestamp = req.headers.get(WEBHOOK_HEADERS.timestamp);
  const nonce = req.headers.get(WEBHOOK_HEADERS.nonce);
  const jobId = req.headers.get(WEBHOOK_HEADERS.jobId);
  const signature = req.headers.get(WEBHOOK_HEADERS.signature);
  if (!kid || !timestamp || !nonce || !jobId || !signature) return { ok: false, reason: "missing_headers" };

  if (!/^\d{1,12}$/.test(timestamp) || !UUID_RE.test(jobId) || nonce.length < 16 || nonce.length > 128) {
    return { ok: false, reason: "malformed" };
  }
  const skewSeconds = Math.abs(now.getTime() / 1000 - Number(timestamp));
  if (skewSeconds > WEBHOOK_MAX_SKEW_SECONDS) return { ok: false, reason: "stale_timestamp" };

  const key = await prisma.webhookSigningKey.findUnique({ where: { kid } });
  if (!key) return { ok: false, reason: "unknown_key" };
  if (key.status === "REVOKED" || key.revokedAt) return { ok: false, reason: "revoked_key" };
  if (now < key.notBefore || (key.notAfter && now > key.notAfter)) {
    return { ok: false, reason: "key_not_valid_now" };
  }

  let valid = false;
  try {
    const message = canonicalWebhookString({
      kid,
      timestamp,
      nonce,
      jobId,
      method: req.method,
      path: req.path,
      body: req.rawBody,
    });
    valid = cryptoVerify(null, Buffer.from(message, "utf8"), publicKeyFromRaw(key.publicKey), Buffer.from(signature, "base64url"));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad_signature" };

  if (req.bodyJobId !== undefined && req.bodyJobId.toLowerCase() !== jobId.toLowerCase()) {
    return { ok: false, reason: "job_mismatch" };
  }

  try {
    await prisma.webhookDelivery.create({ data: { kid, nonce, jobId } });
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "replayed_nonce" };
    throw err;
  }
  return { ok: true, kid, jobId, nonce };
}
