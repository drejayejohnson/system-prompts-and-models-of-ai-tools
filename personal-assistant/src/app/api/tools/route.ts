import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { runTool, TOOLS } from "@/lib/tools";
import { safeTimeZone } from "@/lib/prompts";

// Executes one tool call for the voice assistant. Chat runs the same tools
// server-side inside /api/chat.
export async function POST(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;

  const { name, args, timeZone } = await req.json().catch(() => ({}));
  if (typeof name !== "string" || !TOOLS.some((t) => t.name === name)) {
    return NextResponse.json({ error: "Unknown tool" }, { status: 400 });
  }

  const result = await runTool(name, args && typeof args === "object" ? args : {}, {
    accessToken: session.accessToken,
    timeZone: safeTimeZone(timeZone),
  });
  return NextResponse.json(result);
}
