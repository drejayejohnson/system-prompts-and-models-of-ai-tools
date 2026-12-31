import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { ghlConfigured } from "@/lib/ghl";

// Which integrations have server-side configuration. Never returns key values.
export async function GET() {
  const { denied } = await requireSession();
  if (denied) return denied;
  return NextResponse.json({
    openai: !!process.env.OPENAI_API_KEY,
    anthropic: !!process.env.ANTHROPIC_API_KEY,
    ghl: ghlConfigured(),
  });
}
