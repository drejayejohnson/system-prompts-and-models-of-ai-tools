import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getEmailThread } from "@/lib/gmail";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ threadId: string }> }) {
  const { session, denied } = await requireSession();
  if (denied) return denied;
  if (!session.accessToken) return NextResponse.json({ error: "Google not connected" }, { status: 401 });
  const { threadId } = await params;
  try {
    const messages = await getEmailThread(session.accessToken, threadId);
    return NextResponse.json({ messages });
  } catch (err) {
    console.error("Gmail thread error:", err);
    return NextResponse.json({ error: "Failed to load email" }, { status: 500 });
  }
}
