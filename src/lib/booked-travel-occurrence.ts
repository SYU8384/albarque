import { calendarTitle } from "./updates-calendar-revision";

export type BookedTravelOccurrence = {
  title: string;
  startsAt: string;
  endsAt?: string;
  location?: string;
  allDay?: boolean;
  eventType?: string;
};

const lodging = /\b(?:hotel|resort|inn|hostel|ryokan|accommodation)\b/i;
const flightNumber = (title: string) => title.normalize("NFKC").toUpperCase().match(/\b([A-Z][A-Z0-9]|[0-9][A-Z])[\s-]?([0-9]{2,4}[A-Z]?)\b/)?.slice(1).join("");
const lodgingName = (title: string) => calendarTitle(title).replace(/^(?:stay at|stay in|hotel stay at)\s+/, "");
const validDay = /^\d{4}-\d{2}-\d{2}$/;
const dayAfter = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);

export function isBookedTravelTitle(title: string) {
  return lodging.test(title) || /\bflight\b/i.test(title) || Boolean(flightNumber(title));
}

/** Provider travel copies can describe the same booking using a different title or date-only stay. */
export function sameBookedTravelOccurrence(a: BookedTravelOccurrence, b: BookedTravelOccurrence, timeZone?: string) {
  const aStart = Date.parse(a.startsAt), bStart = Date.parse(b.startsAt);
  const aEnd = Date.parse(a.endsAt ?? ""), bEnd = Date.parse(b.endsAt ?? "");
  if (!Number.isFinite(aStart) || !Number.isFinite(bStart) || !(aEnd > aStart) || !(bEnd > bStart)) return false;
  const aFlight = flightNumber(a.title), bFlight = flightNumber(b.title);
  if (!a.allDay && !b.allDay && aFlight && aFlight === bFlight && /\bflight\b/i.test(a.title + " " + b.title)) {
    return aStart === bStart && aEnd === bEnd;
  }
  const property = lodgingName(a.title);
  if (!lodging.test(a.title + " " + b.title) || !property.includes(" ") || property !== lodgingName(b.title)) return false;
  if (Boolean(a.allDay) === Boolean(b.allDay)) return aStart === bStart && aEnd === bEnd;

  const [dateOnly, timed] = a.allDay ? [a, b] : [b, a];
  if (dateOnly.eventType !== "fromGmail" || !dateOnly.endsAt || !validDay.test(dateOnly.startsAt) || !validDay.test(dateOnly.endsAt)) return false;
  const formatter = timeZone ? new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }) : undefined;
  const dates = [[timed.startsAt.slice(0, 10), timed.endsAt!.slice(0, 10)]];
  if (formatter) dates.push([formatter.format(new Date(timed.startsAt)), formatter.format(new Date(timed.endsAt!))]);
  // Gmail all-day bookings can cover the checkout date. Its end date is exclusive.
  return dates.some(([checkIn, checkout]) => validDay.test(checkIn) && validDay.test(checkout) &&
    dateOnly.startsAt === checkIn && (dateOnly.endsAt === checkout || dateOnly.endsAt === dayAfter(checkout)));
}
