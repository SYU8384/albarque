import { parseTodayScope, type TodayContext, type TodayScope } from "@/lib/today-context";
import { createSupabaseAdmin } from "./supabase-admin";
import { resolveTimeZone, startOfDayInTimeZone, zonedCalendarDate, addDays } from "./email-chat-context";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";
import { withCalendarTimeMeaning } from "@/lib/calendar-time-meaning";

/** Resolve source IDs under the authenticated owner. Caller text is never evidence. */
export async function readTodayContext(userId: string, value: TodayScope, zone?: string, db = createSupabaseAdmin()): Promise<TodayContext> {
  const scope = parseTodayScope(value), timeZone = resolveTimeZone(zone), now = new Date();
  const date = zonedCalendarDate(now, timeZone);
  const from = startOfDayInTimeZone(date, timeZone), to = startOfDayInTimeZone(addDays(date, 1), timeZone);
  let incomplete = false;
  const tables = { project: "workspace_plans", task: "workspace_tasks" } as const;
  // A fixed set of owner-scoped reads; preserve source ordering at the join.
  const sourceReads = Promise.all((["project", "task"] as const).map(async kind => {
    const sources: TodayContext["sources"] = [];
    const refs = scope.sources.filter(s => s.kind === kind);
    if (!refs.length) return sources;
    const [result, milestones] = await Promise.all([
      db.from(tables[kind]).select("*").eq("user_id", userId).in("id", refs.map(s => s.id)),
      kind === "project"
        ? db.from("workspace_project_milestones").select("project_id,title,status,due_at,updated_at").eq("user_id", userId).in("project_id", refs.map(s => s.id)).limit(120)
        : undefined,
    ]);
    if (result.error) { incomplete = true; return sources; }
    if ((result.data?.length ?? 0) < new Set(refs.map(s => s.id)).size) incomplete = true;
    if (milestones?.error) incomplete = true;
    for (const row of result.data ?? []) {
      const ref = refs.find(s => s.id === row.id);
      if (!ref || ["done", "dismissed", "archived", "complete", "skipped"].includes(String(row.status))) continue;
      // Only bounded source fields enter the model; never connector/auth state.
      const r = row as unknown as Record<string, unknown>;
      sources.push({ ...ref, title: String(r.title ?? ""), evidence: {
        status: r.status, summary: String(r.summary ?? "").slice(0, 800), deadline: r.deadline_at ?? r.deadline_date ?? r.due_at ?? r.target_at,
        scheduledStart: r.scheduled_start_at ?? r.scheduled_start, scheduledEnd: r.scheduled_end_at ?? r.scheduled_end,
        updatedAt: r.updated_at, milestones: milestones?.data?.filter(m => m.project_id === row.id), context: briefHandoff(r.project_context),
        handoff: r.correspondence && typeof r.correspondence === "object" ? briefHandoff((r.correspondence as Record<string, unknown>).handoff) : undefined,
      } });
    }
    return sources;
  }));
  // One owner-scoped summary projection, without loading bodies, threads or attachments.
  const emails = scope.sources.filter(s => s.kind === "email");
  const emailRead = (async () => {
    const sources: TodayContext["sources"] = [];
    if (!emails.length) return sources;
    const result = await db.from("email_messages").select("id,subject,received_at,triage_summary,triage_suggested_action,triage_due_at,triage_priority,triage_queue").eq("user_id", userId).in("id", emails.map(s => s.id));
    if (result.error || (result.data?.length ?? 0) < new Set(emails.map(s => s.id)).size) incomplete = true;
    for (const mail of result.data ?? []) {
      const ref = emails.find(s => s.id === mail.id);
      if (ref) sources.push({ ...ref, title: mail.subject ?? "", evidence: { receivedAt: mail.received_at,
        summary: String(mail.triage_summary ?? "").slice(0, 800), nextStep: String(mail.triage_suggested_action ?? "").slice(0, 400), deadline: mail.triage_due_at,
        priority: mail.triage_priority, status: mail.triage_queue,
      } });
    }
    return sources;
  })();
  const scheduleRead = Promise.allSettled([
    db.from("workspace_calendar_items").select("id,title,kind,starts_at,ends_at,all_day").eq("user_id", userId).lt("starts_at", to.toISOString()).or(`starts_at.gte.${from.toISOString()},ends_at.gt.${from.toISOString()}`).limit(200),
    listPrimaryCalendarOccurrences(userId, from.getTime(), to.getTime()),
  ]);
  const [groupedSources, emailSources, [local, external]] = await Promise.all([sourceReads, emailRead, scheduleRead]);
  const sources = [...groupedSources.flat(), ...emailSources];
  const schedule: unknown[] = [];
  // periodMarker/blocksTime tell the model which entries only mark a period, like a term ending.
  if (local.status === "fulfilled" && !local.value.error) schedule.push(...(local.value.data ?? []).map(row => withCalendarTimeMeaning({
    id: row.id, title: String(row.title ?? ""), kind: row.kind ?? undefined, startsAt: row.starts_at, endsAt: row.ends_at ?? undefined, allDay: row.all_day,
  }))); else incomplete = true;
  if (external.status === "fulfilled") schedule.push(...(external.value ?? []).filter(e => !e.declined).slice(0, 200).map(e => withCalendarTimeMeaning({ title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, transparent: e.transparent }))); else incomplete = true;
  return { now: now.toISOString(), day: scope.day, timeZone, selectedKey: scope.selectedKey, sources, schedule, incomplete };
}

function briefHandoff(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  return { status: String(v.status ?? "").slice(0, 400), nextStep: String(v.nextStep ?? "").slice(0, 400) };
}
