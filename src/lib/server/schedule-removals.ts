import { createHash } from "node:crypto";
import type { ScheduleDeletionProposal } from "@/lib/schedule-deletion-proposals";
import type { createSupabaseAdmin } from "./supabase-admin";

type DB = ReturnType<typeof createSupabaseAdmin>;
export type ScheduleRemoval = NonNullable<ScheduleDeletionProposal["removal"]>;

/**
 * A removal claim is per occurrence and permanent (a provider write is never repeated), so it is also
 * the durable record of what removing that date did. Same digest as `analysisDigest([occurrenceId])`.
 */
export const scheduleRemovalClaimId = (occurrenceId: string) =>
  "schedule-delete:v1:" + createHash("sha256").update(JSON.stringify([occurrenceId])).digest("hex");

/** The recorded removal of each occurrence that has one: confirmed "deleted", anything else "unverified". */
export async function scheduleRemovals(userId: string, occurrenceIds: string[], db: DB) {
  const removals = new Map<string, ScheduleRemoval>();
  const ids = [...new Set(occurrenceIds)];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const claims = new Map(ids.slice(offset, offset + 100).map(eventId => [scheduleRemovalClaimId(eventId), eventId]));
    const { data, error } = await db.from("manager_update_calendar_cache").select("id,payload")
      .eq("user_id", userId).in("id", [...claims.keys()]);
    if (error) throw new Error("Could not load schedule removals.");
    for (const row of (data ?? []) as Array<{ id: string; payload: { status?: unknown } | null }>) {
      const eventId = claims.get(row.id);
      if (eventId) removals.set(eventId, row.payload?.status === "deleted" ? "deleted" : "unverified");
    }
  }
  return removals;
}

/** Proposals with what an earlier removal recorded for each date. */
export function withRemovals(proposals: ScheduleDeletionProposal[], removals: ReadonlyMap<string, ScheduleRemoval>) {
  return proposals.map(item => {
    const removal = removals.get(item.occurrence.id);
    return removal ? { ...item, removal } : item;
  });
}

/** Every proposed date was confirmed removed, so nothing is left to review. */
export const allRemoved = (proposals: ScheduleDeletionProposal[], removals: ReadonlyMap<string, ScheduleRemoval>) =>
  proposals.length > 0 && proposals.every(item => removals.get(item.occurrence.id) === "deleted");
