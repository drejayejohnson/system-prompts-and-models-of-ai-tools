import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { IdempotencyConflictError, hashRequest, withIdempotency } from "@/lib/idempotency";
import { makeProject, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

describe("withIdempotency", () => {
  it("runs the handler once and replays the stored response for a repeated key", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    let runs = 0;
    const call = () =>
      withIdempotency(
        { userId: user.id, projectId: project.id, route: "POST /export", key: "k1", requestBody: { format: "FCPXML_1_14" } },
        async () => ({ status: 202, body: { exportId: `e${++runs}` } })
      );

    const first = await call();
    const second = await call();
    expect(runs).toBe(1);
    expect(first).toEqual({ status: 202, body: { exportId: "e1" }, replayed: false });
    expect(second).toEqual({ status: 202, body: { exportId: "e1" }, replayed: true });
  });

  it("executes the handler exactly once when the same key arrives concurrently", async () => {
    const user = await makeUser();
    let runs = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        withIdempotency({ userId: user.id, route: "POST /chat", key: "same", requestBody: { message: "cut it" } }, async () => {
          runs++;
          await new Promise((r) => setTimeout(r, 100));
          return { status: 200, body: { ok: true } };
        })
      )
    );
    expect(runs).toBe(1);
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(rejected).toHaveLength(5);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(IdempotencyConflictError);
      expect(r.reason.httpStatus).toBe(409);
    }
  });

  it("rejects a reused key with a different body as 422", async () => {
    const user = await makeUser();
    const base = { userId: user.id, route: "POST /export", key: "k" };
    await withIdempotency({ ...base, requestBody: { format: "FCPXML_1_14" } }, async () => ({ status: 202, body: {} }));
    await expect(
      withIdempotency({ ...base, requestBody: { format: "EDL_CMX3600" } }, async () => ({ status: 202, body: {} }))
    ).rejects.toMatchObject({ reason: "payload_mismatch", httpStatus: 422 });
  });

  it("scopes keys per user and per route", async () => {
    const a = await makeUser();
    const b = await makeUser();
    let runs = 0;
    const h = async () => ({ status: 200, body: { n: ++runs } });
    await withIdempotency({ userId: a.id, route: "r1", key: "k", requestBody: {} }, h);
    await withIdempotency({ userId: b.id, route: "r1", key: "k", requestBody: {} }, h);
    await withIdempotency({ userId: a.id, route: "r2", key: "k", requestBody: {} }, h);
    expect(runs).toBe(3);
  });

  it("releases the key when the handler throws so the client can retry", async () => {
    const user = await makeUser();
    const args = { userId: user.id, route: "r", key: "k", requestBody: {} };
    await expect(withIdempotency(args, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await prisma.idempotencyKey.count()).toBe(0);
    await expect(withIdempotency(args, async () => ({ status: 200, body: "ok" }))).resolves.toMatchObject({ replayed: false });
  });

  it("lets an expired key be reused", async () => {
    const user = await makeUser();
    const args = { userId: user.id, route: "r", key: "k", requestBody: {} };
    let runs = 0;
    const h = async () => ({ status: 200, body: ++runs });
    await withIdempotency({ ...args, now: new Date("2030-01-01T00:00:00Z") }, h);
    const later = await withIdempotency({ ...args, now: new Date("2030-01-02T00:00:01Z") }, h);
    expect(later).toMatchObject({ body: 2, replayed: false });
  });

  it("runs without storing anything when no key is supplied", async () => {
    const user = await makeUser();
    await withIdempotency({ userId: user.id, route: "r", key: null, requestBody: {} }, async () => ({ status: 200, body: 1 }));
    expect(await prisma.idempotencyKey.count()).toBe(0);
  });

  it("hashes bodies independent of key order", () => {
    expect(hashRequest({ a: 1, b: { c: 2, d: 3 } })).toBe(hashRequest({ b: { d: 3, c: 2 }, a: 1 }));
    expect(hashRequest({ a: 1 })).not.toBe(hashRequest({ a: 2 }));
  });
});
