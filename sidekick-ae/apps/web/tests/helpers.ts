import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { canonicalWebhookString, WEBHOOK_HEADERS } from "@/lib/webhook";
import { DEFAULT_SAFETY_LIMITS } from "@/lib/contracts";

export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"${t.tablename}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} CASCADE`);
}

export async function makeUser() {
  return prisma.user.create({ data: { email: `${randomUUID()}@example.test` } });
}

export async function makeProject(userId?: string) {
  const uid = userId ?? (await makeUser()).id;
  return prisma.project.create({ data: { userId: uid, name: "Interview" } });
}

export async function makeClip(
  projectId: string,
  overrides: Partial<{ role: "AROLL" | "BROLL"; status: "INGESTING" | "INGESTED" | "TRANSCRIBING" | "TRANSCRIBED"; durationFrames: number; isVfr: boolean }> = {}
) {
  const asset = await prisma.mediaAsset.create({
    data: {
      projectId,
      kind: "ORIGINAL",
      status: "READY",
      bucket: "test-bucket",
      s3Key: `clips/${randomUUID()}.mp4`,
      filename: "interview.mp4",
      contentType: "video/mp4",
      sizeBytes: 1024n,
    },
  });
  const clip = await prisma.clip.create({
    data: {
      projectId,
      originalAssetId: asset.id,
      role: overrides.role ?? "AROLL",
      status: overrides.status ?? "TRANSCRIBED",
      isVfr: overrides.isVfr ?? false,
      fpsNum: 30000,
      fpsDen: 1001,
      durationFrames: overrides.durationFrames ?? 3000,
      durationSecondsDecimal: 100.1,
    },
  });
  await prisma.mediaAsset.update({ where: { id: asset.id }, data: { clipId: clip.id } });
  return { clip, asset };
}

export function ingestInput(clipId: string, assetId: string) {
  return { clipId, source: { assetId, bucket: "test-bucket", s3Key: "k" }, limits: DEFAULT_SAFETY_LIMITS };
}

export function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { privateKey, publicKeyB64: raw.toString("base64url") };
}

export function signedRequest(args: {
  privateKey: KeyObject;
  kid: string;
  jobId: string;
  body: string;
  now: Date;
  nonce?: string;
  path?: string;
  method?: string;
}) {
  const timestamp = String(Math.floor(args.now.getTime() / 1000));
  const nonce = args.nonce ?? randomUUID() + randomUUID();
  const path = args.path ?? "/api/webhooks/processor";
  const method = args.method ?? "POST";
  const message = canonicalWebhookString({ kid: args.kid, timestamp, nonce, jobId: args.jobId, method, path, body: args.body });
  const signature = sign(null, Buffer.from(message, "utf8"), args.privateKey).toString("base64url");
  const headers = new Headers({
    [WEBHOOK_HEADERS.kid]: args.kid,
    [WEBHOOK_HEADERS.timestamp]: timestamp,
    [WEBHOOK_HEADERS.nonce]: nonce,
    [WEBHOOK_HEADERS.jobId]: args.jobId,
    [WEBHOOK_HEADERS.signature]: signature,
  });
  return { method, path, headers, rawBody: args.body, now: args.now };
}
