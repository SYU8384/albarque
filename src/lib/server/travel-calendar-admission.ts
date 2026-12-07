import { isBookedTravelTitle, sameBookedTravelOccurrence, type BookedTravelOccurrence } from "@/lib/booked-travel-occurrence";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { sameCalendarOccurrence } from "@/lib/updates-calendar-revision";
import type { SupabaseLike } from "./email-work-job-queue";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";

const day = 86400000;

export function matchesExistingTravel(mutation: ProposedWorkspaceMutation, events: BookedTravelOccurrence[], timeZone?: string) {
  if (mutation.kind !== "create_calendar_item" || !isBookedTravelTitle(mutation.calendarItem.title)) return false;
  const event = mutation.calendarItem;
  return events.some(saved => sameBookedTravelOccurrence(event, saved, timeZone) ||
    sameCalendarOccurrence(event, saved) && (!event.endsAt || Date.parse(event.endsAt) === Date.parse(saved.endsAt ?? "")));
}

export async function existingTravelProposalIds(userId: string, mutations: ProposedWorkspaceMutation[], db: SupabaseLike) {
  const timestamps = mutations.flatMap(mutation =>
    mutation.kind === "create_calendar_item" && isBookedTravelTitle(mutation.calendarItem.title)
      ? [Date.parse(mutation.calendarItem.startsAt)] : []).filter(Number.isFinite);
  if (!timestamps.length) return new Set<string>();
  const from = Math.min(...timestamps) - day, to = Math.max(...timestamps) + day;
  const [local, connector, settings] = await Promise.all([
    db.from("workspace_calendar_items").select("title,starts_at,ends_at,all_day,location")
      .eq("user_id", userId).gte("starts_at", new Date(from).toISOString()).lt("starts_at", new Date(to).toISOString()),
    db.from("calendar_connectors").select("status").eq("user_id", userId).eq("provider", "google").maybeSingle(),
    db.from("manager_proactive_settings").select("time_zone").eq("user_id", userId).maybeSingle(),
  ]);
  if (local.error || connector.error || settings.error) throw new Error("Could not check existing calendar bookings.");
  const connected = connector.data?.status === "configured"
    ? await listPrimaryCalendarOccurrences(userId, from, to, AbortSignal.timeout(8000)) : [];
  if (!connected) throw new Error("Could not verify existing bookings in Google Calendar.");
  const events = [
    ...(local.data ?? []).map(row => ({ title: row.title, startsAt: row.starts_at, endsAt: row.ends_at ?? undefined,
      allDay: row.all_day, location: row.location ?? undefined })),
    ...connected.filter(event => !event.declined),
  ];
  return new Set(mutations.filter(mutation => matchesExistingTravel(mutation, events, settings.data?.time_zone ?? undefined))
    .map(mutation => mutation.id));
}
