import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { requireSession } from "@/lib/session";
import { getAnthropic, CHAT_MODEL } from "@/lib/anthropic";
import { claudeTools, runTool } from "@/lib/tools";
import { chatSystemPrompt, safeTimeZone } from "@/lib/prompts";
import type { ChatStreamEvent } from "@/types";

// Long tool-using turns need more than the default serverless time limit.
export const maxDuration = 120;

const MAX_TOOL_ROUNDS = 8;
const MAX_HISTORY = 40;

interface IncomingMessage {
  role: "user" | "assistant";
  content: string;
}

function toClaudeMessages(raw: unknown): Anthropic.MessageParam[] {
  if (!Array.isArray(raw)) return [];
  const msgs = raw
    .filter(
      (m): m is IncomingMessage =>
        !!m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim() !== ""
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content }));
  // The API requires the conversation to open with a user turn.
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}

function describe(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "The Anthropic API key is missing or invalid.";
  if (err instanceof Anthropic.RateLimitError) return "The assistant is rate limited right now. Try again in a moment.";
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach the assistant. Check the connection and try again.";
  if (err instanceof Anthropic.APIError) return `The assistant returned an error (${err.status ?? "unknown"}).`;
  return "Something went wrong while answering.";
}

// Streams newline-delimited JSON events (see ChatStreamEvent). Claude can call
// the shared tools; each round's results are fed back until it stops asking.
export async function POST(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;

  const body = await req.json().catch(() => ({}));
  const messages = toClaudeMessages(body.messages);
  if (!messages.length) return NextResponse.json({ error: "messages required" }, { status: 400 });

  const timeZone = safeTimeZone(body.timeZone);
  const ctx = { accessToken: session.accessToken, timeZone };
  const encoder = new TextEncoder();

  const readable = new ReadableStream({
    async start(controller) {
      const emit = (event: ChatStreamEvent) =>
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));

      try {
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          const stream = getAnthropic().messages.stream(
            {
              model: CHAT_MODEL,
              max_tokens: 8000,
              system: chatSystemPrompt(timeZone),
              tools: claudeTools(),
              messages,
            },
            { signal: req.signal }
          );
          stream.on("text", (text) => emit({ type: "text", text }));
          const message = await stream.finalMessage();

          if (message.stop_reason !== "tool_use") {
            if (message.stop_reason === "max_tokens") {
              emit({ type: "text", text: "\n\n_(The reply was cut off because it reached the length limit.)_" });
            } else if (message.stop_reason === "refusal") {
              emit({ type: "error", message: "The assistant declined to answer that request." });
            }
            break;
          }

          if (round === MAX_TOOL_ROUNDS) {
            emit({ type: "error", message: "Stopped after too many steps. Try asking for a smaller piece at a time." });
            break;
          }

          const calls = message.content.filter(
            (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
          );
          const results: Anthropic.ToolResultBlockParam[] = await Promise.all(
            calls.map(async (call) => {
              emit({ type: "tool", name: call.name });
              const result = await runTool(call.name, call.input as Record<string, unknown>, ctx);
              if (result.pending) emit({ type: "confirm", action: result.pending });
              return {
                type: "tool_result" as const,
                tool_use_id: call.id,
                content: JSON.stringify(result.output),
                is_error: result.isError,
              };
            })
          );

          // All results for one round go back together in a single user turn.
          messages.push({ role: "assistant", content: message.content });
          messages.push({ role: "user", content: results });
          emit({ type: "text", text: "\n\n" });
        }
      } catch (err) {
        if (!req.signal.aborted) {
          console.error("Claude chat error:", err);
          emit({ type: "error", message: describe(err) });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new NextResponse(readable, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
