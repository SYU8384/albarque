import { calendarBlocksTime, calendarPeriodMarker } from "@/lib/calendar-time-meaning";
import { calendarNoticeDays, type CalendarNotice } from "@/lib/updates-calendar-dates";
import { createSupabaseAdmin } from "./supabase-admin";
import { getGoogleCalendarAccessToken } from "./calendar-connector";
import { readGoogleCalendarPages } from "./google-calendar-read";
import { GOOGLE_CALENDAR_EVENTS_URL } from "./google-calendar-sync";
import type { EmailEvidenceRevision } from "./email-evidence";

export type CalendarReviewEvidence = {
  mailbox: EmailEvidenceRevision;
  attachments: Array<{ id: string; sha256: string }>;
};

type GoogleOccurrence = {
  id: string;
  iCalUID?: string;
  summary?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  location?: string;
  status?: string;
  visibility?: string;
  eventType?: string;
  recurringEventId?: string;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: Array<{ self?: boolean; responseStatus?: string; displayName?: string }>;
  transparency?: string;
  extendedProperties?: { private?: { albarqueCalendarItemId?: string } };
};

/** Read the connected primary calendar, expanding individual recurring occurrences. */
export async function listUpdateCalendarOccurrences(userId: string, from: number, to: number) {
  return (await listPrimaryCalendarOccurrences(userId, from, to)) ?? [];
}

export async function listPrimaryCalendarOccurrences(userId: string, from: number, to: number, signal?: AbortSignal, options: { includePeople?: boolean } = {}) {
  const token = await getGoogleCalendarAccessToken(userId);
  if (!token) return undefined;
  return readPrimaryCalendarOccurrences(token, from, to, signal, options);
}

async function readPrimaryCalendarOccurrences(token: string, from: number, to: number, signal?: AbortSignal, options: { includePeople?: boolean } = {}) {
  const url = new URL(GOOGLE_CALENDAR_EVENTS_URL);
  url.search = new URLSearchParams({
    timeMin: new Date(from).toISOString(),
    timeMax: new Date(to).toISOString(),
    singleEvents: "true",
    maxResults: "250",
    fields: options.includePeople
      ? "nextPageToken,items(id,iCalUID,summary,start,end,location,status,eventType,recurringEventId,organizer(email,displayName,self),attendees(displayName,self,responseStatus),transparency,visibility,extendedProperties/private)"
      : "nextPageToken,items(id,iCalUID,summary,start,end,location,status,eventType,recurringEventId,organizer(email,self),attendees(self,responseStatus),transparency,visibility,extendedProperties/private)",
  }).toString();
  const events = await readGoogleCalendarPages<GoogleOccurrence>(url, { authorization: "Bearer " + token }, signal);
  return events.flatMap(event => {
    const startsAt = event.start?.dateTime ?? event.start?.date;
    if (!event.summary || !startsAt || event.status === "cancelled" || event.extendedProperties?.private?.albarqueCalendarItemId) return [];
    return [{ id: "google:" + event.id, title: event.summary, startsAt, endsAt: event.end?.dateTime ?? event.end?.date,
      ...(event.iCalUID ? { icalUid: event.iCalUID } : {}),
      location: event.location, eventType: event.eventType, seriesId: event.recurringEventId, organizer: event.organizer?.email, ...(event.organizer?.self ? {organizerSelf:true} : {}),
      declined: event.attendees?.some(attendee => attendee.self && attendee.responseStatus === "declined"),
      transparent: event.transparency === "transparent", allDay:  Boolean(event.start?.date), readOnly: true,
      ...(event.visibility === "private" || event.visibility === "confidential" ? { private: true as const } : {}),
      ...(options.includePeople ? { participants: [...new Set([
        ...(!event.organizer?.self && event.organizer?.displayName ? [event.organizer.displayName] : []),
        ...(event.attendees ?? []).flatMap(attendee => !attendee.self && attendee.responseStatus !== "declined" && attendee.displayName ? [attendee.displayName] : []),
      ])].sort().slice(0, 8) } : {}) }];
  });
}

type UpdateOccurrence = { title: string; startsAt: string; endsAt?: string; location?: string; allDay?: boolean; transparent?: boolean; kind?: string };

function promptOccurrence(event: UpdateOccurrence) {
  return { title: event.title.slice(0, 160), startsAt: event.startsAt, endsAt: event.endsAt,
    location: event.location?.slice(0, 120), allDay: event.allDay, blocksTime: calendarBlocksTime(event),
    ...(calendarPeriodMarker(event) ? { periodMarker: true as const } : {}) };
}

function boundOccurrences(events: UpdateOccurrence[], count: number, bytes: number) {
  const selected = events.slice(0, count).map(promptOccurrence);
  while (Buffer.byteLength(JSON.stringify(selected)) > bytes) selected.pop();
  return selected;
}

async function loadNoticeDays(userId: string, days: ReturnType<typeof calendarNoticeDays>) {
  const db = createSupabaseAdmin();
  const signal = AbortSignal.timeout(8000);
  const token = getGoogleCalendarAccessToken(userId);
  const limit = Math.floor(48 / days.length);
  const budget = Math.floor(6000 / days.length);
  const checkedDays = await Promise.all(days.map(async ({ date, from, through }) => {
    // Workspace all-day events carry their civil date in UTC, independent of the user's zone.
    const utcStart = date + "T00:00:00.000Z";
    const utcEnd = new Date(Date.parse(utcStart) + 86400000).toISOString();
    const [local, google] = await Promise.allSettled([
      db.from("workspace_calendar_items").select("title,starts_at,ends_at,location,all_day,kind")
        .eq("user_id", userId)
        .or([
          `and(all_day.eq.true,starts_at.gte.${utcStart},starts_at.lt.${utcEnd})`,
          `and(or(all_day.eq.false,all_day.is.null),starts_at.gte.${from},starts_at.lt.${through})`,
        ].join(","))
        .order("starts_at").order("id").limit(limit + 1).abortSignal(signal),
      token.then(value => value ? readPrimaryCalendarOccurrences(value, Date.parse(from), Date.parse(through), signal) : undefined),
    ]);
    const localRows = local.status === "fulfilled" && !local.value.error ? local.value.data ?? [] : undefined;
    const connected = google.status === "fulfilled" ? google.value : undefined;
    const events = [
      ...(localRows ?? []).map(row => ({ title: row.title, startsAt: row.starts_at, endsAt: row.ends_at ?? undefined,
        location: row.location ?? undefined, allDay: row.all_day ?? undefined, kind: row.kind })),
      ...(connected ?? []).filter(event => !event.declined && (event.allDay
        ? event.startsAt === date
        : Date.parse(event.startsAt) >= Date.parse(from) && Date.parse(event.startsAt) < Date.parse(through))),
    ].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    const occurrences = boundOccurrences(events, limit, budget);
    return { date, from, through, occurrences, truncated: occurrences.length < events.length,
      albarque: localRows ? "checked" as const : "unavailable" as const,
      googlePrimary: google.status === "rejected" ? "unavailable" as const : connected ? "checked" as const : "not_connected" as const };
  }));
  return {
    from: days[0].from, through: days[days.length - 1].through,
    connectedCalendarAvailable: checkedDays.every(day => day.googlePrimary === "checked"),
    truncated: checkedDays.some(day => day.truncated),
    checkedDays: checkedDays.map(({ occurrences: _occurrences, ...day }) => day),
    occurrences: checkedDays.flatMap(day => day.occurrences),
  };
}

/** Read the dates named in the notice; a general preview has no complete date coverage. */
export async function loadUpdatesCalendarContext(userId: string, local: UpdateOccurrence[], now = Date.now(), notice?: CalendarNotice) {
  const days = notice ? calendarNoticeDays(notice, now) : [];
  if (days.length) return loadNoticeDays(userId, days);
  const through = now + 90 * 86400000;
  const connected = await listPrimaryCalendarOccurrences(userId, now, through, AbortSignal.timeout(8000)).catch(() => undefined);
  const occurrences = [...local, ...(connected ?? []).filter(event => !event.declined)]
    .filter(event => Date.parse(event.startsAt) > now && Date.parse(event.startsAt) <= through)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const selected = boundOccurrences(occurrences, 48, 6000);
  return {
    from: new Date(now).toISOString(), through: new Date(through).toISOString(),
    connectedCalendarAvailable: connected !== undefined, truncated: occurrences.length > selected.length,
    checkedDays: undefined, occurrences: selected,
  };
}