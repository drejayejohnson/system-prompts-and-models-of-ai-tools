import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { IdempotencyConflictError } from "./idempotency";

/** JSON response that also serializes BigInt columns (as strings). */
export function json(data: unknown, status = 200, headers?: Record<string, string>): NextResponse {
  const body = JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  return new NextResponse(body, { status, headers: { "Content-Type": "application/json", ...headers } });
}

export const unauthorized = () => json({ error: "Unauthorized" }, 401);
export const notFound = () => json({ error: "Not found" }, 404);
export const badRequest = (details: unknown) => json({ error: "Invalid request", details }, 400);

export function idempotencyError(err: unknown): NextResponse | null {
  if (err instanceof IdempotencyConflictError) return json({ error: err.message, reason: err.reason }, err.httpStatus);
  return null;
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

/** Constant-time check of an `Authorization: Bearer` header against a secret. */
export function hasBearerToken(req: Request, expected: string | undefined): boolean {
  if (!expected) return false;
  const header = req.headers.get("authorization") ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}
