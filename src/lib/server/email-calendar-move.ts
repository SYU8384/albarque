import { localizedCopy } from "@/lib/preferences";
import { latestEmailText } from "@/lib/email-latest-text";
import { createHash } from "node:crypto";
import { localInstant } from "@/lib/updates-schedule";
import type { AgentEmailTriageResult, AgentEmailWorkspaceProposalResult, InboundEmailEvent, ProposedWorkspaceMutation } from "@/lib/types";
import { calendarNoticeDays } from "@/lib/updates-calendar-dates";
import { calendarTitle, mentionsCalendarTitle } from "@/lib/updates-calendar-revision";
import { calendarGapSettings } from "./calendar-gaps";
import type { SupabaseLike } from "./email-triage-types";
import { loadUpdatesCalendarContext } from "./updates-calendar-context";

const dateChangeSubject = /\b(?:date change|change of date|rescheduled|postponed)\b/i;
const declaredMove = /\b(?:moved|rescheduled|shifted|changed)\s+from\s+([\s\S]+?)\s+to\s+([\s\S]+)/i;
const unavailableThenReplacement = /([\s\S]+?\bnot available\b[\s\S]+?),?\s+so\s+we\s+(?:have\s+)?decided\s+to\s+([\s\S]+\binstead\b[\s\S]*)/i;
// Match the date in the current authored message.
const uncertainChange = /\b(?:if|unless|might|could|may (?:be|move|change)|proposed|tentative|pending|not (?:moved|rescheduled|shifted|changed))\b|\?/i;

export const calendarMoveJobReason = "calendar_move";
export const calendarMoveGuard = "A saved event has a reviewable date change.";

async function inspectCalendarMove(userId: string, event: InboundEmailEvent, db: SupabaseLike) {
  if (!dateChangeSubject.test(event.subject) || event.gmailLabels?.some(label => label === "SPAM" || label === "TRASH")) return;
  const body = latestEmailText(event.text ?? "");
  const move = body.split(/\r?\n[ \t]*\r?\n|(?<=[!?])\s+|(?<=\.)\s+(?=[A-Z])/).map(sentence =>
    uncertainChange.test(sentence) ? null : sentence.match(declaredMove) ?? sentence.match(unavailableThenReplacement),
  ).find(Boolean);
  if (!move) return;

  const settings = await calendarGapSettings(userId, db).catch(() => undefined);
  if (settings === undefined) return;
  if (settings?.paused || (settings?.connected_preferences?.sources &&
      !["email", "calendar"].every(source => settings.connected_preferences!.sources!.includes(source)))) return;

  const receivedAt = event.receivedAt;
  const now = Date.now();
  const notice = { timeZone: settings?.time_zone ?? "UTC", subject: "", receivedAt };
  const oldDays = calendarNoticeDays({ ...notice, text: move[1] }, now);
  const newDays = calendarNoticeDays({ ...notice, text: move[2] }, now);
  if (oldDays.length !== 1 || newDays.length !== 1 || oldDays[0].date === newDays[0].date) return;
  const calendar = await loadUpdatesCalendarContext(userId, [], now, { ...notice, text: move[0] }).catch(() => undefined);

  const onDay = (event: { startsAt: string; allDay?: boolean }, day: typeof oldDays[number]) =>
    event.allDay ? event.startsAt.slice(0, 10) === day.date :
      Date.parse(event.startsAt) >= Date.parse(day.from) && Date.parse(event.startsAt) < Date.parse(day.through);
  const occurrences = calendar?.occurrences.filter(item => !item.periodMarker) ?? [];
  const referencesOldEvent = (item: { title: string; location?: string }) => {
    if (mentionsCalendarTitle(event.subject, item.title)) return true;
    // An organizer can rename a dinner to a lunch or gathering when moving it.
    // Require both the shared name and the old venue for a qualified title match.
    const storedTitle = calendarTitle(item.title);
    const sharedName = storedTitle.replace(/\s+(?:dinner|lunch|gathering|meeting|seminar)$/, "");
    const venue = item.location?.replace(/\s*\([^()]*\)\s*$/, "").trim();
    return sharedName !== storedTitle && sharedName.includes(" ") &&
      mentionsCalendarTitle(event.subject, sharedName) && Boolean(venue && mentionsCalendarTitle(move[1], venue));
  };
  const oldItems = occurrences.filter(item => onDay(item, oldDays[0]) && referencesOldEvent(item));
  const matchingOldItem = oldItems.length === 1 ? oldItems[0] : undefined;
  const alreadyUpdated = matchingOldItem && occurrences.some(item => onDay(item, newDays[0]) &&
    (calendarTitle(item.title) === calendarTitle(matchingOldItem.title) || mentionsCalendarTitle(event.subject, item.title)));
  const target = !alreadyUpdated && !calendar?.truncated ? matchingOldItem : undefined;
  return { target, body, quote: move[0], date: newDays[0].date, timeZone: notice.timeZone, locale: settings?.locale };
}

export async function reviewSavedCalendarMove(
  userId: string, event: InboundEmailEvent, triage: AgentEmailTriageResult, db: SupabaseLike,
): Promise<{ triage: AgentEmailTriageResult; needsProposal: boolean } | undefined> {
  if (triage.disposition !== "inbox" || !["fyi", "review"].includes(triage.queue)) return;
  const move = await inspectCalendarMove(userId, event, db);
  if (!move) return;
  const needsProposal = Boolean(move.target && replacementSlot(move));

  return { needsProposal, triage: {
    ...triage,
    queue: "review",
    action: "none",
    priority: triage.priority === "high" ? "high" : "medium",
    relevance: "useful_work_context",
    reason: move.target
      ? localizedCopy(move.locale, "The organizer moved an event still saved on the original date.", "组织者更改了活动日期，日历仍保留原日期。", "主催者が日程を変更しましたが、カレンダーには変更前の日付が残っています。")
      : localizedCopy(move.locale, "The organizer announced a change to an event date.", "组织者通知了活动日期变更。", "主催者が日程の変更を知らせました。"),
    suggestedAction: needsProposal
      ? localizedCopy(move.locale, "Review the calendar update proposal.", "审核日程变更提议。", "予定変更の提案を確認してください。")
      : localizedCopy(move.locale, "Review the announced schedule change.", "查看日程变更通知。", "日程の変更を確認してください。"),
    evidence: [...(triage.evidence ?? []), move.quote.slice(0, 500)],
    flags: triage.flags.filter(flag => flag !== "deadline"),
    dueAt: undefined,
  } };
}

function replacementSlot(move: NonNullable<Awaited<ReturnType<typeof inspectCalendarMove>>>) {
  const meal = /\b(?:decided to (?:have|hold|meet for)|will (?:have|hold|meet for))\s+(?:a\s+)?(lunch|dinner)\b/i.exec(move.quote)?.[1]?.toLowerCase();
  const range = /^(?:[ \t]*[-*][ \t]*)?([^:\r\n]{1,80}):[ \t]*(\d{1,2}):([0-5]\d)[ \t]*(am|pm)?[ \t]*[-–—][ \t]*(\d{1,2}):([0-5]\d)[ \t]*(am|pm)?[ \t]*$/gim;
  const times = [...move.body.matchAll(range)].filter(line => meal
    ? calendarTitle(line[1]) === meal
    : /^(?:time|new time|meeting time)$/.test(calendarTitle(line[1])));
  const venues = [...move.body.matchAll(/^(?:[ \t]*[-*][ \t]*)?(?:venue|location):[ \t]*([^\r\n]{3,250})$/gim)];
  if (times.length !== 1 || venues.length !== 1) return;
  const [timeQuote, , startHour, startMinute, startPeriod, endHour, endMinute, endPeriod] = times[0];
  if (Boolean(startPeriod) !== Boolean(endPeriod)) return;
  const asClock = (hour: string, minute: string, period?: string) => {
    const value = Number(hour);
    if (period ? value < 1 || value > 12 : value > 23) return;
    return String(period ? value % 12 + (period.toLowerCase() === "pm" ? 12 : 0) : value).padStart(2, "0") + ":" + minute;
  };
  const start = asClock(startHour, startMinute, startPeriod);
  const end = asClock(endHour, endMinute, endPeriod);
  const startsAt = start && localInstant(move.date, start, move.timeZone);
  const endsAt = end && localInstant(move.date, end, move.timeZone);
  const [venueQuote, venue] = venues[0];
  const location = venue.trim();
  if (!startsAt || !endsAt || startsAt >= endsAt || /\b(?:tbd|tba|tentative|to be confirmed)\b/i.test(location)) return;
  return { startsAt, endsAt, location, meal, evidence: [move.quote.trim(), timeQuote.trim(), venueQuote.trim()] };
}

export async function buildCalendarMoveProposal(
  userId: string, messageId: string, event: InboundEmailEvent, db: SupabaseLike,
): Promise<{ proposal: AgentEmailWorkspaceProposalResult; mutations: ProposedWorkspaceMutation[] } | undefined> {
  const move = await inspectCalendarMove(userId, event, db);
  if (!move?.target) return;
  const slot = replacementSlot(move);
  if (!slot || Date.parse(slot.startsAt) <= Date.now()) return;
  const { data, error } = await db.from("workspace_calendar_items").select("*").eq("user_id", userId)
    .eq("title", move.target.title).eq("starts_at", move.target.startsAt).limit(2);
  if (error) throw new Error(error.message);
  if (data?.length !== 1) return;
  const [existing] = data;
  if (Boolean(existing.all_day) !== Boolean(move.target.allDay) || (existing.location ?? "") !== (move.target.location ?? "")) return;
  const title = slot.meal ? existing.title.replace(/\b(?:dinner|lunch)$/i, slot.meal === "lunch" ? "Lunch" : "Dinner") : existing.title;
  const date = new Intl.DateTimeFormat(move.locale ?? "en", { timeZone: move.timeZone, month: "short", day: "numeric" }).format(new Date(slot.startsAt));
  const summary = localizedCopy(move.locale,
    "Move " + title + " to " + date + " at " + slot.location + ".",
    "将 " + title + " 改至 " + date + "，地点为 " + slot.location + "。",
    title + " を " + date + " の " + slot.location + " に変更します。",
  );
  const proposal = { packetTitle: title, summary, reason: summary, replySuggested: false, existingMatches: [], proposals: [] };
  const hash = createHash("sha256").update(JSON.stringify([messageId, existing.id, slot.startsAt])).digest("hex");
  const id = [hash.slice(0, 8), hash.slice(8, 12), "5" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
  return { proposal, mutations: [{
    id, kind: "update_calendar_item", calendarItemId: existing.id,
    patch: { title, startsAt: slot.startsAt, endsAt: slot.endsAt, location: slot.location, allDay: false },
    targetSnapshot: { table: "workspace_calendar_items", id: existing.id, digest: createHash("sha256").update(JSON.stringify(existing)).digest("hex") },
    reason: summary, evidence: slot.evidence,
  }] };
}
