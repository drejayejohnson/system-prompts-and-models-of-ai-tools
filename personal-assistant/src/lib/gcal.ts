import { google } from "googleapis";
import type { CalendarEvent, CreateEventParams } from "@/types";

function getCalendarClient(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.calendar({ version: "v3", auth });
}

/** Midnight today in the given IANA time zone, as an absolute instant. */
function startOfDayIn(timeZone?: string): Date {
  const now = new Date();
  if (!timeZone) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Wall-clock time in the zone, expressed as if it were server-local time.
  const wall = new Date(now.toLocaleString("en-US", { timeZone }));
  const offset = wall.getTime() - Math.floor(now.getTime() / 1000) * 1000;
  wall.setHours(0, 0, 0, 0);
  return new Date(wall.getTime() - offset);
}

export async function listCalendarEvents(
  accessToken: string,
  options: { days?: number; calendarId?: string; timeZone?: string } = {}
): Promise<CalendarEvent[]> {
  const cal = getCalendarClient(accessToken);
  const { days = 7, calendarId = "primary", timeZone } = options;

  const from = startOfDayIn(timeZone);
  const res = await cal.events.list({
    calendarId,
    timeMin: from.toISOString(),
    timeMax: new Date(from.getTime() + (days + 1) * 86_400_000 - 1).toISOString(),
    timeZone,
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 50,
  });

  const events = res.data.items ?? [];

  return events.map((e) => ({
    id: e.id!,
    title: e.summary ?? "(no title)",
    description: e.description ?? undefined,
    start: e.start?.dateTime ?? e.start?.date ?? "",
    end: e.end?.dateTime ?? e.end?.date ?? "",
    location: e.location ?? undefined,
    attendees: (e.attendees ?? []).map((a) => a.email!).filter(Boolean),
    isAllDay: !e.start?.dateTime,
    calendarId,
  }));
}

export async function createCalendarEvent(
  accessToken: string,
  params: CreateEventParams,
  calendarId = "primary"
): Promise<CalendarEvent> {
  const cal = getCalendarClient(accessToken);

  const res = await cal.events.insert({
    calendarId,
    requestBody: {
      summary: params.title,
      description: params.description,
      location: params.location,
      // A dateTime with an offset is taken as-is; one without is read in timeZone.
      start: { dateTime: params.start, timeZone: params.timeZone },
      end: { dateTime: params.end, timeZone: params.timeZone },
      attendees: params.attendees?.map((email) => ({ email })),
    },
  });

  const e = res.data;
  return {
    id: e.id!,
    title: e.summary ?? params.title,
    description: e.description ?? undefined,
    start: e.start?.dateTime ?? e.start?.date ?? params.start,
    end: e.end?.dateTime ?? e.end?.date ?? params.end,
    location: e.location ?? undefined,
    attendees: (e.attendees ?? []).map((a) => a.email!).filter(Boolean),
    isAllDay: !e.start?.dateTime,
    calendarId,
  };
}
