import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { isUniqueViolation } from "./jobs";

const TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredResponse {
  status: number;
  body: unknown;
}

export class IdempotencyConflictError extends Error {
  constructor(
    public readonly reason: "payload_mismatch" | "in_flight",
    message: string
  ) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
  /** 422 when the key was reused for a different request, 409 while the first is still running. */
  get httpStatus(): number {
    return this.reason === "payload_mismatch" ? 422 : 409;
  }
}

export function hashRequest(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

/** JSON with object keys sorted, so key order does not change the hash. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export interface IdempotencyArgs {
  userId: string;
  projectId?: string;
  route: string;
  /** Value of the Idempotency-Key header. When absent the handler just runs. */
  key: string | null;
  requestBody: unknown;
  now?: Date;
}

export interface IdempotentResult extends StoredResponse {
  replayed: boolean;
}

/**
 * Run `handler` at most once per (user, route, key).
 *
 * The key row is inserted before the handler runs, so of two concurrent
 * requests with the same key exactly one executes; the other gets a 409 until
 * the first finishes and the stored response afterwards. If the handler throws,
 * the key is released so the client can retry.
 */
export async function withIdempotency(
  args: IdempotencyArgs,
  handler: () => Promise<StoredResponse & { jobId?: string }>
): Promise<IdempotentResult> {
  if (!args.key) {
    const { status, body } = await handler();
    return { status, body, replayed: false };
  }

  const now = args.now ?? new Date();
  const requestHash = hashRequest(args.requestBody);
  const where = { userId_route_key: { userId: args.userId, route: args.route, key: args.key } };

  // An expired key no longer protects anything; drop it so it can be reused.
  await prisma.idempotencyKey.deleteMany({
    where: { userId: args.userId, route: args.route, key: args.key, expiresAt: { lt: now } },
  });

  let rowId: string;
  try {
    const row = await prisma.idempotencyKey.create({
      data: {
        userId: args.userId,
        projectId: args.projectId,
        route: args.route,
        key: args.key,
        requestHash,
        expiresAt: new Date(now.getTime() + TTL_MS),
      },
    });
    rowId = row.id;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await prisma.idempotencyKey.findUnique({ where });
    if (!existing) {
      throw new IdempotencyConflictError("in_flight", "Idempotency key is being released; retry");
    }
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyConflictError(
        "payload_mismatch",
        "Idempotency-Key was already used with a different request body"
      );
    }
    if (existing.responseJson === null) {
      throw new IdempotencyConflictError("in_flight", "A request with this Idempotency-Key is still in progress");
    }
    const stored = existing.responseJson as unknown as StoredResponse;
    return { status: stored.status, body: stored.body, replayed: true };
  }

  try {
    const { status, body, jobId } = await handler();
    await prisma.idempotencyKey.update({
      where: { id: rowId },
      data: { responseJson: { status, body } as Prisma.InputJsonValue, jobId },
    });
    return { status, body, replayed: false };
  } catch (err) {
    await prisma.idempotencyKey.deleteMany({ where: { id: rowId } });
    throw err;
  }
}
