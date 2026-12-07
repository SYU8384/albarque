import ICAL from "ical.js";

/**
 * Parses iTIP invitation mail (RFC 5546 / iMIP) into plain records.
 *
 * Only REQUEST, CANCEL and REPLY are invites. Anything else (PUBLISH "add to calendar" files,
 * missing METHOD, malformed text) yields no records. Parsing never throws.
 *
 * Time zones come only from the file's own VTIMEZONE blocks or, when the file names an IANA zone
 * without one, from the runtime's Intl database. Nothing is registered in ical.js's global
 * TimezoneService, so one tenant's file cannot change how another tenant's file is read.
 */

export type CalendarInviteMethod = "REQUEST" | "CANCEL" | "REPLY";

export type ParsedCalendarAttendee = {
  email: string;
  name: string | null;
  partstat: string | null;
};

export type ParsedCalendarInvite = {
  method: CalendarInviteMethod;
  uid: string;
  /** UTC ISO instant, or YYYY-MM-DD for an all-day occurrence; null for the series itself. */
  recurrenceId: string | null;
  sequence: number;
  /** UTC ISO instant; null when the file has no usable DTSTAMP. */
  dtstamp: string | null;
  /** Event-level STATUS (CONFIRMED, TENTATIVE, CANCELLED), upper case. */
  status: string | null;
  summary: string | null;
  /** UTC ISO instant. All-day events start at 00:00 UTC of their date. Null only in a REPLY. */
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  /** The DTSTART TZID as written (IANA or Windows name); null for UTC or floating times. */
  tzid: string | null;
  rrule: string | null;
  location: string | null;
  conferenceUrl: string | null;
  organizer: { email: string; name: string | null } | null;
  /** The ATTENDEE entry that matches one of the receiving account's addresses. */
  attendee: ParsedCalendarAttendee | null;
};

export type ParseCalendarInviteOptions = {
  /** Content-Type `method` parameter, used when the file itself has no METHOD. */
  mimeMethod?: string | null;
  /** The receiving account's address and aliases, any case. */
  ownAddresses?: Iterable<string>;
};

export const MAX_CALENDAR_INVITE_BYTES = 512 * 1024;
const MAX_EVENTS_PER_FILE = 50;
const MAX_TEXT = 1000;
const INVITE_METHODS = new Set<CalendarInviteMethod>(["REQUEST", "CANCEL", "REPLY"]);
const MEETING_URL =
  /https:\/\/(?:meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|[\w.-]*zoom\.us|[\w.-]*webex\.com|whereby\.com|meet\.jit\.si|[\w.-]*gotomeeting\.com|chime\.aws)\/[^\s<>"')\]]*/i;

type IcalProperty = InstanceType<typeof ICAL.Property>;
type IcalComponent = InstanceType<typeof ICAL.Component>;
type IcalTime = InstanceType<typeof ICAL.Time>;

export function parseCalendarInvite(
  input: string | Uint8Array,
  options: ParseCalendarInviteOptions = {},
): ParsedCalendarInvite[] {
  try {
    const text = typeof input === "string" ? input : Buffer.from(input).toString("utf8");
    if (!text || Buffer.byteLength(text, "utf8") > MAX_CALENDAR_INVITE_BYTES) return [];
    if (!/BEGIN:VCALENDAR/i.test(text)) return [];
    const root = new ICAL.Component(ICAL.parse(unfoldLooseLineEndings(text)));
    const calendars = root.name === "vcalendar" ? [root] : root.getAllSubcomponents("vcalendar");
    const own = new Set([...(options.ownAddresses ?? [])].map(normalizeAddress).filter(Boolean));
    const results: ParsedCalendarInvite[] = [];
    for (const calendar of calendars) {
      const method = inviteMethod(calendar, options.mimeMethod);
      if (!method) continue;
      for (const vevent of calendar.getAllSubcomponents("vevent").slice(0, MAX_EVENTS_PER_FILE)) {
        const invite = readEvent(calendar, vevent, method, own);
        if (invite) results.push(invite);
      }
    }
    return results;
  } catch {
    return [];
  }
}

function inviteMethod(calendar: IcalComponent, mimeMethod: string | null | undefined) {
  const declared = stringValue(calendar.getFirstPropertyValue("method")) ?? mimeMethod ?? "";
  const method = declared.trim().toUpperCase() as CalendarInviteMethod;
  return INVITE_METHODS.has(method) ? method : null;
}

function readEvent(
  calendar: IcalComponent,
  vevent: IcalComponent,
  method: CalendarInviteMethod,
  own: Set<string>,
): ParsedCalendarInvite | null {
  const uid = stringValue(vevent.getFirstPropertyValue("uid"))?.trim();
  if (!uid || uid.length > 1000) return null;
  const startProp = vevent.getFirstProperty("dtstart");
  const start = startProp ? readInstant(calendar, startProp) : null;
  // A REPLY may omit DTSTART (RFC 5546 3.2.3); the stored row keeps the request's times.
  if (!start && method !== "REPLY") return null;
  const endProp = vevent.getFirstProperty("dtend");
  const end = endProp ? readInstant(calendar, endProp) : null;
  let endsAt = end?.iso ?? null;
  if (!endsAt && start) {
    const duration = vevent.getFirstPropertyValue("duration") as InstanceType<typeof ICAL.Duration> | null;
    const seconds = duration && typeof duration.toSeconds === "function" ? duration.toSeconds() : null;
    if (seconds !== null && Number.isFinite(seconds) && seconds >= 0) endsAt = new Date(Date.parse(start.iso) + seconds * 1000).toISOString();
    else if (start.allDay) endsAt = new Date(Date.parse(start.iso) + 86_400_000).toISOString();
  }
  const recurrenceProp = vevent.getFirstProperty("recurrence-id");
  const recurrence = recurrenceProp ? readInstant(calendar, recurrenceProp) : null;
  const sequenceValue = Number(vevent.getFirstPropertyValue("sequence") ?? 0);
  const dtstampProp = vevent.getFirstProperty("dtstamp");
  const rrule = vevent.getFirstPropertyValue("rrule");
  const location = clip(stringValue(vevent.getFirstPropertyValue("location")));
  const description = stringValue(vevent.getFirstPropertyValue("description"));
  return {
    method,
    uid,
    recurrenceId: recurrence ? (recurrence.allDay ? recurrence.iso.slice(0, 10) : recurrence.iso) : null,
    sequence: Number.isInteger(sequenceValue) && sequenceValue >= 0 && sequenceValue <= 2_147_483_647 ? sequenceValue : 0,
    dtstamp: dtstampProp ? readInstant(calendar, dtstampProp)?.iso ?? null : null,
    status: stringValue(vevent.getFirstPropertyValue("status"))?.trim().toUpperCase() || null,
    summary: clip(stringValue(vevent.getFirstPropertyValue("summary"))),
    startsAt: start?.iso ?? null,
    endsAt,
    allDay: start?.allDay ?? false,
    tzid: start?.tzid ?? null,
    rrule: rrule ? clip(String(rrule.toString())) : null,
    location,
    conferenceUrl: conferenceUrl(vevent, location, description),
    organizer: organizer(vevent),
    attendee: matchingAttendee(vevent, own),
  };
}

type Instant = { iso: string; allDay: boolean; tzid: string | null };

function readInstant(calendar: IcalComponent, prop: IcalProperty): Instant | null {
  const value = prop.getFirstValue() as IcalTime | null;
  if (!value || typeof value !== "object" || !("year" in value)) return null;
  const { year, month, day } = value;
  if (value.isDate) {
    const ms = Date.UTC(year, month - 1, day);
    return finite(ms) ? { iso: new Date(ms).toISOString(), allDay: true, tzid: null } : null;
  }
  const wall = Date.UTC(year, month - 1, day, value.hour, value.minute, value.second);
  if (!finite(wall)) return null;
  const tzid = stringValue(prop.getParameter("tzid"))?.trim() || null;
  if (!tzid || value.zone?.tzid === "UTC") return { iso: new Date(wall).toISOString(), allDay: false, tzid: null };
  const ms = fromOwnTimezone(calendar, value, tzid) ?? fromIanaZone(wall, tzid) ?? wall;
  return finite(ms) ? { iso: new Date(ms).toISOString(), allDay: false, tzid: clip(tzid, 200) } : null;
}

/** Applies the VTIMEZONE that the same file defines for this TZID. */
function fromOwnTimezone(calendar: IcalComponent, value: IcalTime, tzid: string): number | null {
  const definition = calendar
    .getAllSubcomponents("vtimezone")
    .find((zone) => stringValue(zone.getFirstPropertyValue("tzid")) === tzid);
  if (!definition) return null;
  try {
    const zone = new ICAL.Timezone({ component: definition, tzid });
    const local = new ICAL.Time(
      { year: value.year, month: value.month, day: value.day, hour: value.hour, minute: value.minute, second: value.second, isDate: false },
      zone,
    );
    const seconds = local.toUnixTime();
    return Number.isFinite(seconds) ? seconds * 1000 : null;
  } catch {
    return null;
  }
}

/** Interprets a wall time in an IANA zone the file references but does not define. */
function fromIanaZone(wallAsUtc: number, tzid: string): number | null {
  const zone = tzid.replace(/^\/+/, "");
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  } catch {
    return null;
  }
  const offset = (instant: number) => {
    const parts = Object.fromEntries(format.formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - instant;
  };
  const first = wallAsUtc - offset(wallAsUtc);
  return wallAsUtc - offset(first);
}

function organizer(vevent: IcalComponent) {
  const prop = vevent.getFirstProperty("organizer");
  const email = prop ? mailtoAddress(prop.getFirstValue()) : null;
  if (!prop || !email) return null;
  return { email, name: clip(stringValue(prop.getParameter("cn")), 300) };
}

function matchingAttendee(vevent: IcalComponent, own: Set<string>): ParsedCalendarAttendee | null {
  if (!own.size) return null;
  for (const prop of vevent.getAllProperties("attendee")) {
    const email = mailtoAddress(prop.getFirstValue());
    if (!email || !own.has(email)) continue;
    return {
      email,
      name: clip(stringValue(prop.getParameter("cn")), 300),
      partstat: stringValue(prop.getParameter("partstat"))?.trim().toUpperCase() || "NEEDS-ACTION",
    };
  }
  return null;
}

function conferenceUrl(vevent: IcalComponent, location: string | null, description: string | null) {
  const candidates = [
    ...vevent.getAllProperties("conference").map((prop) => stringValue(prop.getFirstValue())),
    stringValue(vevent.getFirstPropertyValue("x-google-conference")),
    stringValue(vevent.getFirstPropertyValue("x-microsoft-skypeteamsmeetingurl")),
    stringValue(vevent.getFirstPropertyValue("x-microsoft-onlinemeetingconflink")),
  ];
  for (const candidate of candidates) {
    const url = candidate?.trim();
    if (url && /^https:\/\//i.test(url) && url.length <= 2000) return url;
  }
  for (const text of [location, description]) {
    const match = text?.match(MEETING_URL);
    if (match && match[0].length <= 2000) return match[0];
  }
  return null;
}

function mailtoAddress(value: unknown) {
  const text = stringValue(value)?.trim();
  if (!text) return null;
  const address = normalizeAddress(text.replace(/^mailto:/i, ""));
  return address.includes("@") ? address : null;
}

export function normalizeAddress(value: string) {
  return value.trim().replace(/^<|>$/g, "").toLowerCase();
}

function stringValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof (value as { toString?: unknown }).toString === "function") return String(value);
  return null;
}

function clip(value: string | null, max = MAX_TEXT) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function finite(ms: number) {
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15;
}

/** ical.js requires CRLF or LF; some senders mix bare CR. */
function unfoldLooseLineEndings(text: string) {
  return text.replace(/\r(?!\n)/g, "\r\n");
}
