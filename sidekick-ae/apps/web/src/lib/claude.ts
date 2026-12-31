import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";

/**
 * The one place the app talks to Claude: one request, one structured answer.
 * Everything the model returns is checked again by the caller before use.
 */

export const DEFAULT_ROUGHCUT_MODEL = "claude-opus-5-6";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

/** The answer format. `cut` is null when the turn does not call for a new cut. */
export const modelOutputSchema = z.object({
  reply: z.string(),
  cut: z
    .object({
      rationale: z.string(),
      selections: z.array(
        z.object({
          clip: z.string(),
          firstSegment: z.number().int(),
          lastSegment: z.number().int(),
        })
      ),
    })
    .nullable(),
});
export type ModelOutput = z.infer<typeof modelOutputSchema>;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ModelRequest {
  /** How to behave. Identical on every request, so it caches. */
  instructions: string;
  /** The project's transcripts. Changes only when footage does, so it caches too. */
  transcript: string;
  /** Earlier turns, then the new message last. */
  messages: ChatTurn[];
  timeoutMs: number;
}

export interface ModelUsage {
  /** All input tokens, cached or not. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type ModelFailure =
  | "refused" // the model declined the request
  | "truncated" // ran out of output room
  | "bad_output" // never produced the answer format
  | "not_configured" // missing or rejected credentials
  | "rejected" // the API would not take the request (e.g. too large)
  | "busy" // rate limited or overloaded
  | "unavailable"; // network or server error

export type ModelTurn =
  | { ok: true; output: ModelOutput; usage: ModelUsage; model: string }
  | { ok: false; failure: ModelFailure; usage: ModelUsage; model: string };

export interface RoughCutModel {
  readonly model: string;
  generate(request: ModelRequest): Promise<ModelTurn>;
}

const NO_USAGE: ModelUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export function claudeRoughCutModel(
  options: { client?: Anthropic; model?: string; effort?: string } = {}
): RoughCutModel {
  const model = options.model ?? process.env.ROUGHCUT_MODEL ?? DEFAULT_ROUGHCUT_MODEL;
  const wanted = options.effort ?? process.env.ROUGHCUT_EFFORT ?? "medium";
  const effort: Effort = (EFFORTS as readonly string[]).includes(wanted) ? (wanted as Effort) : "medium";
  let client = options.client;

  return {
    model,
    async generate(request) {
      try {
        client ??= new Anthropic();
        const response = await client.beta.messages.parse(
          {
            model,
            max_tokens: 16000,
            // If the model declines on policy grounds, the API retries on a fallback model in the same call.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort, format: betaZodOutputFormat(modelOutputSchema) },
            system: [
              { type: "text", text: request.instructions },
              { type: "text", text: request.transcript, cache_control: { type: "ephemeral" } },
            ],
            messages: request.messages,
          },
          { timeout: request.timeoutMs, maxRetries: 1 }
        );
        const usage: ModelUsage = {
          cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
          inputTokens:
            response.usage.input_tokens +
            (response.usage.cache_read_input_tokens ?? 0) +
            (response.usage.cache_creation_input_tokens ?? 0),
          outputTokens: response.usage.output_tokens,
        };
        const failed = (failure: ModelFailure): ModelTurn => ({ ok: false, failure, usage, model: response.model });
        if (response.stop_reason === "refusal") return failed("refused");
        if (response.stop_reason === "max_tokens") return failed("truncated");
        if (response.stop_reason !== "end_turn" || !response.parsed_output) return failed("bad_output");
        return { ok: true, output: response.parsed_output, usage, model: response.model };
      } catch (err) {
        const failed = (failure: ModelFailure): ModelTurn => ({ ok: false, failure, usage: NO_USAGE, model });
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
          return failed("not_configured");
        }
        if (err instanceof Anthropic.RateLimitError) return failed("busy");
        if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
          console.error("Claude rejected the rough-cut request:", err.message);
          return failed("rejected");
        }
        if (err instanceof Anthropic.APIError) return failed(err.status === 529 ? "busy" : "unavailable");
        if (err instanceof Anthropic.CredentialsError) return failed("not_configured");
        // A reply that was not the JSON we asked for. It was billed, but its token counts are lost.
        if (err instanceof Anthropic.AnthropicError) return failed("bad_output");
        if (err instanceof SyntaxError) return failed("bad_output");
        throw err;
      }
    },
  };
}
