/** Whether this calendar entry reserves time, independently of how long it is displayed. */
export type CalendarTimeMeaning = {
  title: string; startsAt?: string; endsAt?: string; allDay?: boolean; transparent?: boolean;
  kind?: string; blocksTime?: boolean;
};

// Imports and some calendars store a holiday period as timed midnight-to-midnight entries.
const wholeDaySpan = 23 * 60 * 60 * 1000;

// Match complete date-marker labels, never a word such as "holiday" inside a party or booking.
const academicMarker = /^(?:(?:special university|university|public|national|bank) holiday|(?:winter|summer|spring|autumn|fall|christmas|new year) holidays?|(?:winter|summer|spring|autumn|fall) (?:break|vacation)|holidays? (?:begins?|starts?|ends?)|(?:(?:first|second|third|1st|2nd|3rd|spring|summer|autumn|fall|winter) )?(?:classes|class|term|semester|quarter|school|academic year) (?:begins?|starts?|resumes?|ends?)|classes held\s*[—–:-]\s*labor thanksgiving day|labor thanksgiving day|(?:冬季|夏季|春季)?休業(?:開始|終了)?|(?:冬|夏|春)休み(?:開始|終了)?|(?:授業|学期)(?:開始|終了)|(?:寒假|暑假|假期)(?:开始|结束)?|开学日?)$/iu;

/** A timed entry from local midnight to a later local midnight reads as an all-day entry. */
export function calendarSpansWholeDays(startsAt: string, endsAt?: string) {
  const start = new Date(startsAt), end = new Date(endsAt ?? "");
  const midnight = (date: Date) => date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0;
  return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) &&
    end.getTime() - start.getTime() >= wholeDaySpan && midnight(start) && midnight(end);
}

/**
 * True for an entry that only marks a period or date, such as "First term ends" or
 * "Winter Holidays (Dec 22 - Jan 5)": no one attends it and it reserves no time.
 */
export function calendarPeriodMarker(event: CalendarTimeMeaning): boolean {
  if (event.kind === "deadline") return false;
  const allDay = event.allDay ?? /^\d{4}-\d{2}-\d{2}$/.test(event.startsAt ?? "");
  const span = Date.parse(event.endsAt ?? "") - Date.parse(event.startsAt ?? "");
  if (!allDay && !(span >= wholeDaySpan)) return false;
  return markerTitle(event.title);
}

/** Adds the time meaning a model needs to read a calendar entry correctly. */
export function withCalendarTimeMeaning<T extends CalendarTimeMeaning>(event: T): T & { blocksTime: boolean; periodMarker?: true } {
  return { ...event, blocksTime: calendarBlocksTime(event), ...(calendarPeriodMarker(event) ? { periodMarker: true as const } : {}) };
}

export function calendarBlocksTime(event: CalendarTimeMeaning): boolean {
  if (event.transparent || event.kind === "deadline") return false;
  if (event.blocksTime !== undefined) return event.blocksTime;
  const allDay = event.allDay ?? /^\d{4}-\d{2}-\d{2}$/.test(event.startsAt ?? "");
  const span = Date.parse(event.endsAt ?? "") - Date.parse(event.startsAt ?? "");
  if (!allDay && !(span >= wholeDaySpan)) return true;
  return !markerTitle(event.title);
}

function markerTitle(value: string) {
  // Calendars often append the period, as in "Winter Holidays (Dec 22 - Jan 5)"; a dated suffix does not change the label.
  const title = value.normalize("NFKC").replace(/\s*\([^()]*\d[^()]*\)\s*$/u, "")
    .replace(/^[\p{S}\p{P}\p{M}\s]+|[\p{S}\p{P}\p{M}\s]+$/gu, "").trim();
  return academicMarker.test(title);
}

export const calendarTimeMeaningGuidance = "Calendar entries with periodMarker:true only mark a period or date, such as a term beginning or ending, a holiday or a vacation period; they are not events anyone attends. Use them as context: a class or regular meeting that falls inside a holiday or break may not meet, so ask the user before assuming it is cancelled, and never treat the marker as a commitment. Calendar entries with blocksTime:false are informational or free:holidays, vacation periods, classes/term begin or end markers and deadlines may overlap one another or real commitments without a scheduling conflict. Keep them as date context; never infer attendance, travel, a buffer requirement or a need to reschedule from their overlap. All-day alone does not mean informational: an all-day appointment, trip or conference may reserve time. A timed class is a commitment; a classes-begin date is a marker. Only overlapping time-blocking commitments can establish a possible conflict. A short gap alone is not a concern: back-to-back classes, nearby venues, missing locations and unverified travel stay quiet. For sequential commitments, raise a concern only when a checked route shows a material travel shortfall (at least 10 minutes); do not ask the user to investigate hypothetical conflicts. Do not duplicate the dedicated schedule pipeline's warnings.";
