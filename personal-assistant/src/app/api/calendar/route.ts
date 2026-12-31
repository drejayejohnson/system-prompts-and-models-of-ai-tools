import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { safeTimeZone } from "@/lib/prompts";
import { listCalendarEvents, createCalendarEvent } from "@/lib/gcal";
import type { CreateEventParams } from "@/types";

export async function GET(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;
  if (!session.accessToken) return NextResponse.json({ error: "Google not connected" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const days = parseInt(searchParams.get("days") ?? "7", 10);
  const calendarId = searchParams.get("calendarId") ?? "primary";
  try {
    const events = await listCalendarEvents(session.accessToken, { days, calendarId, timeZone: safeTimeZone(searchParams.get("timeZone")) });
    return NextResponse.json({ events });
  } catch (err) {
    console.error("Calendar list error:", err);
    return NextResponse.json({ error: "Failed to fetch calendar events" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { session, denied } = await requireSession();
  if (denied) return denied;
  if (!session.accessToken) return NextResponse.json({ error: "Google not connected" }, { status: 401 });
  const params = (await req.json()) as CreateEventParams;
  if (!params.title || !params.start || !params.end) return NextResponse.json({ error: "title, start, and end are required" }, { status: 400 });
  try {
    const event = await createCalendarEvent(session.accessToken, { ...params, timeZone: safeTimeZone(params.timeZone) });
    return NextResponse.json({ event });
  } catch (err) {
    console.error("Calendar create error:", err);
    return NextResponse.json({ error: "Failed to create calendar event" }, { status: 500 });
  }
}
