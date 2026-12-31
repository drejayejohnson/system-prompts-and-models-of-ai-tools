import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { createRealtimeClientSecret } from "@/lib/realtime";
import { safeTimeZone } from "@/lib/prompts";

export async function POST(req: NextRequest) {
  const { denied } = await requireSession();
  if (denied) return denied;
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json({ error: "OPENAI_API_KEY is not configured" }, { status: 500 });
  }
  const body = await req.json().catch(() => ({}));
  try {
    const clientSecret = await createRealtimeClientSecret(safeTimeZone(body.timeZone));
    return NextResponse.json({ clientSecret });
  } catch (err) {
    console.error("Failed to create Realtime session:", err);
    return NextResponse.json({ error: "Failed to create voice session" }, { status: 502 });
  }
}
