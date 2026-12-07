import { calendarTitle, sameCalendarOccurrence } from "@/lib/updates-calendar-revision";
import { createSupabaseAdmin } from "./supabase-admin";
import { updateData } from "./connected-update-source";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";
import { calendarGapSuggestion, type CalendarGapMail, type CalendarGapSuggestion } from "./calendar-gap-evidence";
import { attachmentsCarryInvite, calendarInviteMessageIds } from "./email-calendar-invites";

type DB = ReturnType<typeof createSupabaseAdmin>;
const day = 86400000;
export const calendarGapMailColumns = "id,subject,received_at,text_body,html_body,attachment_summaries,triage_decision_evidence";

export async function calendarGapSettings(userId: string, db: Pick<DB, "from">) {
  return updateData<{ locale?: string; time_zone: string; paused: boolean; connected_preferences?: { sources?: string[] } }>(
    db.from("manager_proactive_settings").select("locale,time_zone,paused,connected_preferences")
      .eq("user_id", userId).maybeSingle());
}

export async function checkCalendarGaps(userId: string, events: CalendarGapSuggestion[], db: DB) {
  if (!events.length) return [];
  const starts = events.map(event => Date.parse(event.startsAt));
  const [local, connected] = await Promise.all([
    updateData<Array<{ title: string; starts_at: string; ends_at?: string; location?: string; all_day?: boolean }>>(
      db.from("workspace_calendar_items").select("title,starts_at,ends_at,location,all_day")
        .eq("user_id", userId).in("starts_at", events.map(event => event.startsAt))),
    listPrimaryCalendarOccurrences(userId, Math.min(...starts) - 3600000, Math.max(...starts) + 3600000,
      AbortSignal.timeout(8000)).catch(() => undefined),
  ]);
  const connector = connected === undefined
    ? await updateData(db.from("calendar_connectors").select("status")
      .eq("user_id", userId).eq("provider", "google").maybeSingle()) : null;
  return events.map(event => {
    // An all-day placeholder matches a saved all-day entry of the same title on the same date.
    const sameDay = (row: { title: string; startsAt: string; allDay?: boolean }) =>
      Boolean(row.allDay) && row.startsAt.slice(0, 10) === event.startsAt.slice(0, 10) && calendarTitle(row.title) === calendarTitle(event.title);
    const exists = local?.some(row => event.allDay
      ? sameDay({ title: row.title, startsAt: row.starts_at, allDay: row.all_day })
      : sameCalendarOccurrence(event, {
        title: row.title, startsAt: row.starts_at, endsAt: row.ends_at, location: row.location, allDay: row.all_day,
      })) || connected?.some(row => !row.declined && (event.allDay ? sameDay(row) : sameCalendarOccurrence(event, row)));
    if (exists) return "exists" as const;
    return connector ? "unavailable" as const : "missing" as const;
  });
}

export async function listCalendarGaps(userId: string, urgentOnly: boolean, db: DB = createSupabaseAdmin(), now = Date.now()) {
  const settings = await calendarGapSettings(userId, db);
  if (settings?.paused || (settings?.connected_preferences?.sources &&
      !["email", "calendar"].every(source => settings.connected_preferences!.sources!.includes(source)))) {
    return { gaps: [], unavailable: false };
  }
  const mail = () => db.from("email_messages").select(calendarGapMailColumns).eq("user_id", userId)
    .eq("direction", "incoming").eq("triage_disposition", "inbox")
    .gte("received_at", new Date(now - 90 * day).toISOString()).order("received_at", { ascending: false }).limit(100);
  const [assessed, tickets] = await Promise.all([
    updateData<CalendarGapMail[]>(mail().not("triage_decision_evidence->>calendarCommitmentFingerprint", "is", null)),
    updateData<CalendarGapMail[]>(mail().or("subject.ilike.Your ticket*,subject.ilike.Ticket confirmation*,subject.ilike.Booking confirmation*,subject.ilike.Reservation confirmation*")),
  ]);
  const unique = new Map<string, { id: string; event: CalendarGapSuggestion }>();
  const rows = [...(assessed ?? []), ...(tickets ?? [])];
  // An invite is answered on its card (step 7c), so it never becomes a calendar gap as well.
  const invites = await calendarInviteMessageIds(db, userId, rows)
    .catch(() => new Set(rows.filter(row => attachmentsCarryInvite(row.attachment_summaries)).map(row => row.id)));
  for (const row of rows) {
    if (invites.has(row.id)) continue;
    const event = calendarGapSuggestion(row, settings?.time_zone ?? "UTC", now, { includePast: true });
    if (!event || Date.parse(event.startsAt) > now + (urgentOnly ? day : 30 * day)) continue;
    // Today retains elapsed starts through local midnight; Updates keeps reviewable history.
    if (urgentOnly && Date.parse(event.startsAt) <= now) {
      const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: settings?.time_zone ?? "UTC",
        year: "numeric", month: "2-digit", day: "2-digit" });
      if (localDay.format(new Date(event.startsAt)) !== localDay.format(new Date(now))) continue;
    }
    const key = calendarTitle(event.title) + "|" + event.startsAt;
    if (!unique.has(key)) unique.set(key, { id: row.id, event });
  }
  const candidates = [...unique.values()].sort((a, b) => {
    const pastA = Date.parse(a.event.startsAt) <= now, pastB = Date.parse(b.event.startsAt) <= now;
    if (pastA !== pastB) return Number(pastA) - Number(pastB);
    return pastA ? b.event.startsAt.localeCompare(a.event.startsAt) : a.event.startsAt.localeCompare(b.event.startsAt);
  }).slice(0, 16);
  const availability = await checkCalendarGaps(userId, candidates.map(item => item.event), db);
  return { gaps: candidates.filter((_, index) => availability[index] === "missing"),
    unavailable: availability.includes("unavailable") };
}
