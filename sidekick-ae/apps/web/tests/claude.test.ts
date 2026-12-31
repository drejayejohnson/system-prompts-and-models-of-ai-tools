import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { claudeRoughCutModel } from "@/lib/claude";

const request = {
  instructions: "Be an assistant editor.",
  transcript: "# Transcripts\n\n## C1: a.mp4\n[0] 00:00:00 (2.0s) Hello.",
  messages: [{ role: "user" as const, content: "Make a cut" }],
  timeoutMs: 5000,
};

function message(overrides: Record<string, unknown> = {}, output: unknown = { reply: "Done.", cut: null }) {
  return {
    id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6",
    content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }],
    stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 },
    ...overrides,
  };
}

function modelWith(respond: (body: any, headers: Headers) => Response) {
  const seen: { body: any; headers: Headers }[] = [];
  const client = new Anthropic({
    apiKey: "test-key",
    baseURL: "http://anthropic.test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      seen.push({ body, headers });
      return respond(body, headers);
    },
  });
  return { model: claudeRoughCutModel({ client, model: "claude-opus-5-6", effort: "medium" }), seen };
}
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, type: string) => ok({ type: "error", error: { type, message: "nope" } }, status);

describe("claudeRoughCutModel", () => {
  it("sends instructions, cached transcripts, the conversation and the answer format", async () => {
    const cut = { rationale: "r", selections: [{ clip: "C1", firstSegment: 0, lastSegment: 0 }] };
    const { model, seen } = modelWith(() => ok(message({}, { reply: "Here it is.", cut })));
    const turn = await model.generate(request);

    expect(turn).toEqual({
      ok: true, model: "claude-opus-5-6", output: { reply: "Here it is.", cut },
      usage: { inputTokens: 1212, outputTokens: 34, cacheReadTokens: 1000, cacheWriteTokens: 200 },
    });
    const { body, headers } = seen[0];
    expect(body.model).toBe("claude-opus-5-6");
    expect(body.system).toEqual([
      { type: "text", text: request.instructions },
      { type: "text", text: request.transcript, cache_control: { type: "ephemeral" } },
    ]);
    expect(body.messages).toEqual(request.messages);
    expect(body.output_config.effort).toBe("medium");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(Object.keys(body.output_config.format.schema.properties).sort()).toEqual(["cut", "reply"]);
    expect(body.fallbacks).toBe("default");
    expect(headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(body.thinking).toBeUndefined();
    expect(body.temperature).toBeUndefined();
  });

  it.each([
    ["refusal", "refused"],
    ["max_tokens", "truncated"],
    ["schema_enforcement_failed", "bad_output"],
  ])("reports stop reason %s as %s, with what it cost", async (stop_reason, failure) => {
    const { model } = modelWith(() => ok(message({ stop_reason, content: [] })));
    const turn = await model.generate(request);
    expect(turn).toMatchObject({ ok: false, failure, usage: { outputTokens: 34 } });
  });

  it("reports a reply that is not the answer format as bad output", async () => {
    const { model } = modelWith(() => ok(message({}, '{"reply": "cut off')));
    expect(await model.generate(request)).toMatchObject({ ok: false, failure: "bad_output" });
    const wrongShape = modelWith(() => ok(message({}, { reply: 5 })));
    expect(await wrongShape.model.generate(request)).toMatchObject({ ok: false, failure: "bad_output" });
  });

  it.each([
    [401, "authentication_error", "not_configured"],
    [403, "permission_error", "not_configured"],
    [429, "rate_limit_error", "busy"],
    [529, "overloaded_error", "busy"],
    [400, "invalid_request_error", "rejected"],
    [500, "api_error", "unavailable"],
  ])("maps HTTP %i to %s", async (status, type, failure) => {
    const { model } = modelWith(() => apiError(status, type));
    expect(await model.generate(request)).toMatchObject({ ok: false, failure, usage: { inputTokens: 0, outputTokens: 0 } });
  });

  it("reports a network failure as unavailable", async () => {
    const { model } = modelWith(() => {
      throw new TypeError("fetch failed");
    });
    expect(await model.generate(request)).toMatchObject({ ok: false, failure: "unavailable" });
  });

  it("reports missing credentials as not configured, without calling out", async () => {
    let called = false;
    const client = new Anthropic({ apiKey: null, authToken: null, baseURL: "http://anthropic.test", maxRetries: 0, fetch: async () => { called = true; return ok(message()); } });
    const turn = await claudeRoughCutModel({ client }).generate(request);
    expect(turn).toMatchObject({ ok: false, failure: "not_configured" });
    expect(called).toBe(false);
  });
});
