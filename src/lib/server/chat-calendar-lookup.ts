import type { ChatActivity } from "@/lib/manager-chat-runs";
import { createSupabaseAdmin } from "./supabase-admin";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";
import { withCalendarTimeMeaning } from "@/lib/calendar-time-meaning";

const MAX_EVENTS = 100;
const MAX_WINDOW_MS = 32 * 86400000;
const OFFSET_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export async function lookupChatCalendar(
  userId: string,
  args: Record<string, unknown>,
  reportActivity?: (activity: ChatActivity) => Promise<void>,
  signal?: AbortSignal,
) {
  const { start, end } = args;
  if (Object.keys(args).length !== 2 || typeof start !== "string" || typeof end !== "string" ||
      !OFFSET_TIMESTAMP.test(start) || !OFFSET_TIMESTAMP.test(end)) {
    return { error: "Supply start and end timestamps with explicit time zone offsets." };
  }
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > MAX_WINDOW_MS) {
    return { error: "Choose a positive calendar window of 32 days or less." };
  }

  signal?.throwIfAborted();
  await reportActivity?.("calendar");
  signal?.throwIfAborted();
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(to).toISOString();
  const query = createSupabaseAdmin().from("workspace_calendar_items")
    .select("id,title,kind,starts_at,ends_at,all_day,location")
    .eq("user_id", userId)
    .lt("starts_at", toIso)
    .or(`starts_at.gte.${fromIso},ends_at.gt.${fromIso}`)
    .order("starts_at")
    .limit(MAX_EVENTS + 1);
  const [local, google] = await Promise.allSettled([
    signal ? query.abortSignal(signal) : query,
    listPrimaryCalendarOccurrences(userId, from, to, signal),
  ]);
  signal?.throwIfAborted();
  const localEvents = local.status === "fulfilled" && !local.value.error ? local.value.data ?? [] : undefined;
  const googleEvents = google.status === "fulfilled" ? google.value : undefined;
  const events = [
    ...(localEvents ?? []).map(event => ({
      id: event.id, title: event.title, startsAt: event.starts_at, endsAt: event.ends_at,
      allDay: event.all_day, location: event.location, kind: event.kind ?? undefined, source: "albarque",
    })),
    ...(googleEvents ?? []).map(event => ({ ...event, source: "googlePrimary" })),
  ].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

  return {
    window: { start, end },
    // periodMarker/blocksTime tell the model which entries only mark a period, like a term ending.
    events: events.slice(0, MAX_EVENTS).map(event => withCalendarTimeMeaning({
      ...event, title: event.title.slice(0, 300), location: event.location?.slice(0, 300),
    })),
    coverage: {
      albarque: localEvents ? "checked" : "unavailable",
      googlePrimary: google.status === "rejected" ? "unavailable" : googleEvents ? "checked" : "not_connected",
      truncated: events.length > MAX_EVENTS,
    },
  };
}
