import { createHash } from "node:crypto";
import type { googleCalendarPayload } from "./google-calendar-payload";

export const GOOGLE_CALENDAR_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const eventId = (userId: string, itemId: string) => "om" + createHash("sha256").update(JSON.stringify([userId, itemId])).digest("hex");
type RemoteEvent = { id?: string; status?: string; extendedProperties?: { private?: { albarqueCalendarItemId?: string } } };

/** A remote create and its local link can fail independently. Keep the provider
 * identity stable across processes, retries and a lost local persistence result. */
type CalendarPayload = ReturnType<typeof googleCalendarPayload>;

function replacementBoundary(boundary: CalendarPayload["start"]) {
  // Google merges nested PATCH fields, so clear the previous schedule format.
  return boundary.date === undefined
    ? { ...boundary, date: null }
    : { ...boundary, dateTime: null, timeZone: null };
}

export async function syncGoogleCalendarEvent(token: string, userId: string, itemId: string, externalId: string | null, payload: CalendarPayload): Promise<string> {
  const id = externalId ?? eventId(userId, itemId);
  const url = `${GOOGLE_CALENDAR_EVENTS_URL}/${encodeURIComponent(id)}`;
  const request = (target: string, method: string, body?: Record<string, unknown>) => fetch(target, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000), redirect: "error",
  });
  const patch = { ...payload, start: replacementBoundary(payload.start), end: replacementBoundary(payload.end) };
  let response = externalId ? await request(url, "PATCH", patch)
    : await request(GOOGLE_CALENDAR_EVENTS_URL, "POST", { ...payload, id });
  if (!externalId && response.status === 409) {
    const lookup = await request(url, "GET");
    if (!lookup.ok) throw new Error("Could not reconcile the existing Google Calendar event.");
    const existing = await lookup.json() as RemoteEvent;
    if (existing.id !== id || existing.status === "cancelled" || existing.extendedProperties?.private?.albarqueCalendarItemId !== itemId) {
      throw new Error("The existing Google Calendar event does not match this item.");
    }
    response = await request(url, "PATCH", patch);
  }
  if (!response.ok) throw new Error(`Could not sync the event to Google Calendar (HTTP ${response.status}).`);
  const result = await response.json() as RemoteEvent;
  if (result.id !== id) throw new Error("Google Calendar did not confirm the expected event id.");
  return id;
}
