import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { listEmailThreads, sendEmail } from "@/lib/gmail";
import type { SendEmailParams } from "@/types";

export async function GET(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;
  if (!session.accessToken) return NextResponse.json({ error: "Google not connected" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const maxResults = parseInt(searchParams.get("maxResults") ?? "20", 10);
  const query = searchParams.get("query") ?? "";
  try {
    const threads = await listEmailThreads(session.accessToken, { maxResults, query });
    return NextResponse.json({ threads });
  } catch (err) {
    console.error("Gmail list error:", err);
    return NextResponse.json({ error: "Failed to fetch emails" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;
  if (!session.accessToken) return NextResponse.json({ error: "Google not connected" }, { status: 401 });
  const params = (await req.json()) as SendEmailParams;
  if (!params.to || !params.subject || !params.body) return NextResponse.json({ error: "to, subject, and body are required" }, { status: 400 });
  try {
    const messageId = await sendEmail(session.accessToken, {
      to: String(params.to),
      subject: String(params.subject),
      body: String(params.body),
      threadId: params.threadId ? String(params.threadId) : undefined,
    });
    return NextResponse.json({ messageId });
  } catch (err) {
    console.error("Gmail send error:", err);
    return NextResponse.json({ error: "Failed to send email" }, { status: 500 });
  }
}
