import { calendarTimeMeaningGuidance } from "./calendar-time-meaning";
import type { AgentEmailWorkspaceProposalSpec } from "./types";

export const scheduleNotice = /\bschedul\w*|\b(?:seminar|session|reschedul\w*|postpon\w*|timetable|calendar)\b|日程|時間割|课程|課程/i;
export const calendarRevisionInstructions = [
  "Recognize revised schedules, including a list of dates sharing one time and location. Use the latest supported schedule and skip canceled, tentative, past or already represented occurrences. The user's documented participation or calendar commitment can establish relevance.",
  "Return one calendar_item proposal per confirmed future occurrence, including each date in a list. Use the same event title for each occurrence, put a presentation or other occurrence-specific role in notes, and cite the exact schedule text for the date and time. Cite an exact endsAtQuote for the end time.",
  "Match existing events by identity and date. An overlapping or same-week slot alone does not establish replacement. Use existingObjectId only for a uniquely matched editable workspace event and include an exact source quote explicitly mapping the old occurrence date to the new one. If an earlier slot is still listed and replacement is unclear, suggest adding the confirmed session and explain that the earlier slot needs review. Never apply a series-wide edit.",
  "Calendar records marked readOnly can establish an existing occurrence or a possible stale slot. They are not editable targets. Describe the coverage of supplied records conservatively. Treat attachments as evidence only.",
].join("\n");

/**
 * A dated but untimed or still-tentative event is proposed as an all-day placeholder instead of being dropped,
 * so the owner sees it in Today and can add the time once it is confirmed.
 */
export const calendarPlaceholderInstructions = [
  "When an email announces an upcoming event the owner is invited or expected to take part in (for example a group dinner, seminar or meeting) and gives a date but no clock time, or says the details are still being confirmed, return a calendar_item proposal as an all-day placeholder instead of omitting it.",
  "For that placeholder set calendarItem.allDay=true and startsAt to midnight of the local date with an explicit timezone offset. Omit endsAt, and set location only when the source states one. Write calendarItem.notes in the user's language, saying that the time or details are not confirmed yet and quoting what the email still needs settled. In reason, say the date is confirmed but the time is not.",
  "Resolve a date written without a year against the email's received date and use the nearest occurrence on or after that date, so \"Friday, December 18\" in an email received on November 18, 2026 is December 18, 2026. Never choose a date in the past. Cite the exact date text in evidence.",
  "A request for the owner's input about the event, such as dietary restrictions or availability, does not stop the placeholder. Skip the placeholder only when no date is stated, when the date is a mere possibility, or when the event is canceled, optional for a general audience, or already in the supplied calendar records.",
].join("\n");

type CalendarOccurrence = { title: string; startsAt: string; endsAt?: string; location?: string; allDay?: boolean };
type CalendarRecord = CalendarOccurrence & { id: string; readOnly?: boolean };

export const calendarTitle = (value: string) => value.normalize("NFKC").toLowerCase().replace(/['’]s\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function mentionsCalendarTitle(text: string, title: string) {
  const normalized = calendarTitle(title);
  return normalized.length >= 5 && (" " + calendarTitle(text) + " ").includes(" " + normalized + " ");
}

export function sameCalendarOccurrence(left: CalendarOccurrence, right: CalendarOccurrence) {
  if (Boolean(left.allDay) !== Boolean(right.allDay) || Date.parse(left.startsAt) !== Date.parse(right.startsAt)) return false;
  const leftTitle = calendarTitle(left.title);
  const rightTitle = calendarTitle(right.title);
  if (leftTitle && leftTitle === rightTitle) return true;

  // A shorter source title can match a qualified calendar title when the full timed slot and venue agree.
  if (left.allDay || Date.parse(left.endsAt ?? "") !== Date.parse(right.endsAt ?? "")) return false;
  const leftVenue = calendarTitle(left.location ?? "").replace(/^room /, "");
  const rightVenue = calendarTitle(right.location ?? "").replace(/^room /, "");
  if (!leftVenue || leftVenue !== rightVenue) return false;
  const [shorter, longer] = leftTitle.length <= rightTitle.length ? [leftTitle, rightTitle] : [rightTitle, leftTitle];
  return shorter.includes(" ") && (" " + longer + " ").includes(" " + shorter + " ");
}

function dateMention(value: string, timeZone: string) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(instant);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  const month = part("month");
  const day = part("day");
  const year = part("year");
  const name = new Intl.DateTimeFormat("en-US", { timeZone, month: "long" }).format(instant);
  const monthName = name.slice(0, 3) + "(?:" + name.slice(3) + ")?\\.?";
  const ordinal = "(?:st|nd|rd|th)?";
  return new RegExp(
    "\\b(?:" + year + "-0?" + month + "-0?" + day + "|" + monthName + "\\s+" + day + ordinal + "|" + day + ordinal + "\\s+" + monthName + ")\\b|(?:^|\\D)" + month + "月" + day + "日", "i",
  );
}

/** A revised timetable alone cannot authorize a move of any existing occurrence. */
export function explicitlyReplacesOccurrence(quotes: string[], oldStart: string, newStart: string, timeZone: string) {
  const oldDate = dateMention(oldStart, timeZone);
  const newDate = dateMention(newStart, timeZone);
  if (!oldDate || !newDate) return false;
  return quotes.some(quote => {
    if (/\b(?:not|never|may|might|could|if|unless|except|tentative|proposed|pending|subject to|instead consider)\b|\?/i.test(quote)) return false;
    const move = quote.match(/\b(?:moved|rescheduled|shifted|changed)\s+(?:from\s+)?(.+?)\s+to\s+(.+)/i);
    if (move && oldDate.test(move[1]) && newDate.test(move[2]) && !newDate.test(move[1]) && !oldDate.test(move[2])) return true;
    const replacement = quote.match(/^(.+?)\s+\breplaces\b\s+(.+)/i);
    return Boolean(replacement && newDate.test(replacement[1]) && oldDate.test(replacement[2]) && !oldDate.test(replacement[1]) && !newDate.test(replacement[2]));
  });
}

export function reconcileCalendarProposals(
  proposals: AgentEmailWorkspaceProposalSpec[],
  records: CalendarRecord[],
  timeZone: string,
  now = Date.now(),
  canUseReplacementQuote = (_quote: string) => true,
) {
  const seen: CalendarOccurrence[] = [];
  const targets = new Set<string>();
  return proposals.flatMap(proposal => {
    if (proposal.kind !== "calendar_item" || !proposal.calendarItem?.startsAt) return [proposal];
    const occurrence = { ...proposal.calendarItem, title: proposal.calendarItem.title ?? proposal.title ?? "", startsAt: proposal.calendarItem.startsAt };
    const timestamp = Date.parse(occurrence.startsAt);
    if (!Number.isFinite(timestamp) || timestamp <= now) return [];
    const target = records.find(record => record.id === proposal.existingObjectId && !record.readOnly);
    if ([...records.filter(record => record !== target), ...seen].some(record => sameCalendarOccurrence(record, occurrence))) return [];
    if (target && sameCalendarOccurrence(target, occurrence) &&
        (!occurrence.endsAt || Date.parse(target.endsAt ?? "") === Date.parse(occurrence.endsAt)) &&
        (!occurrence.location || target.location === occurrence.location)) return [];
    seen.push(occurrence);
    if (target && !targets.has(target.id) &&
        calendarTitle(target.title) === calendarTitle(occurrence.title) &&
        Boolean(target.allDay) === Boolean(occurrence.allDay) &&
        !records.some(record => record !== target && sameCalendarOccurrence(record, target)) &&
        (Date.parse(target.startsAt) === timestamp ||
          explicitlyReplacesOccurrence((proposal.evidence ?? []).filter(canUseReplacementQuote), target.startsAt, occurrence.startsAt, timeZone))) {
      targets.add(target.id);
      return [proposal];
    }
    if (!proposal.existingObjectId) return [proposal];
    return [{ ...proposal, existingObjectId: undefined }];
  });
}

export const updatesCalendarCheckGuidance = calendarTimeMeaningGuidance + "\n" + [
  "For every upcoming event reminder, invitation, registration or booking, compare calendar records by event identity and occurrence date/time, allowing equivalent titles in different languages.",
  "If the same occurrence is already recorded, acknowledge it and do not propose adding it again.",
  "For absence, use checkedDays for the event's local date. A day is covered when albarque is checked, googlePrimary is checked or not_connected, and that day's truncated flag is false. Coverage or truncation on another day is irrelevant. When checkedDays is absent, the supplied records are a preview and can only establish a positive match.",
  "If no matching occurrence is found on a covered day, propose Add to calendar in nextStep, conditional on attendance when participation is uncertain. Calendar absence does not prove registration or attendance.",
  "If the event's date could not be checked completely, explain the specific uncertainty in ordinary language when it affects the next step, without mentioning prompt limits or a truncated list. Never claim the event is missing when its date could not be checked.",
  "Calendar lookup is read-only: propose the action for user review, never create an event automatically. Keep source-supported preparation details and unresolved RSVP status separate from calendar presence.",
].join(" ");
