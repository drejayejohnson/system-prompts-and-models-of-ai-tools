import { realtimeTools } from "@/lib/tools";
import { voiceSystemPrompt } from "@/lib/prompts";

export const REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime";

/**
 * Mints a short-lived client secret the browser uses to open a WebRTC call
 * straight to OpenAI. The session (instructions, voice, tools) is fixed here
 * on the server, so the real API key never reaches the browser.
 */
export async function createRealtimeClientSecret(timeZone?: string): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model: REALTIME_MODEL,
        instructions: voiceSystemPrompt(timeZone),
        audio: { output: { voice: process.env.OPENAI_REALTIME_VOICE || "marin" } },
        tools: realtimeTools(),
        tool_choice: "auto",
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`OpenAI client secret request failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { value?: string };
  if (!data.value) throw new Error("OpenAI returned no client secret");
  return data.value;
}
