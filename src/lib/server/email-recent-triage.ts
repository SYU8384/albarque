import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";
import { recordProductEvent } from "./product-activity";
import { RECENT_TRIAGE_DAYS, type RecentTriageDays, type RecentTriageStatus } from "@/lib/email-recent-triage";

/**
 * Owner-requested triage of mail received shortly before Automatic AI was turned on.
 * Background automation never replays older mail by itself; this is the explicit,
 * bounded exception (migration 20261121120000_recent_mail_triage).
 */
export const RECENT_TRIAGE_JOB_REASON = "recent_triage";
/** Recent-mail jobs this request keeps open at once, so live mail is never queued behind it. */
export const RECENT_TRIAGE_OPEN_JOBS = 10;

type Db = Pick<SupabaseClient, "rpc">;
export type RecentTriageRequestOutcome = "accepted" | "request_limit" | "not_allowed" | "nothing_to_sort" | "invalid_window";

/** 0 means "don't sort older mail". Anything else is rejected rather than guessed. */
export function parseRecentTriageDays(value: unknown): RecentTriageDays | undefined {
  return RECENT_TRIAGE_DAYS.includes(value as RecentTriageDays) ? value as RecentTriageDays : undefined;
}

export async function requestRecentMailTriage(userId: string, accountId: string, days: RecentTriageDays, db: Db = createSupabaseAdmin()): Promise<RecentTriageRequestOutcome | "skipped"> {
  if (days === 0) return "skipped";
  const { data, error } = await db.rpc("om_request_email_recent_triage", { p_user: userId, p_account: accountId, p_days: days });
  if (error) throw new Error(error.message);
  if (data === "accepted") await recordProductEvent(userId, "recent_sort_requested", db);
  return data as RecentTriageRequestOutcome;
}

/** Connect-time requests run after the account is saved; a failure never fails the connection. */
export async function requestRecentMailTriageAfterConnect(userId: string, accountId: string, days: RecentTriageDays | undefined, db?: Db) {
  if (!days) return;
  try {
    const outcome = await requestRecentMailTriage(userId, accountId, days, db);
    if (outcome !== "accepted") console.info("[recent-triage] connect request not accepted", { outcome });
  } catch (error) {
    console.error("[recent-triage] connect request failed", { message: error instanceof Error ? error.message : String(error) });
  }
}

export async function recentMailTriageStatus(userId: string, accountId: string, options: { cancel?: boolean } = {}, db: Db = createSupabaseAdmin()): Promise<RecentTriageStatus | null> {
  const { data, error } = await db.rpc("om_email_recent_triage_status", { p_user: userId, p_account: accountId, p_cancel: options.cancel === true });
  if (error) throw new Error(error.message);
  return (data ?? null) as RecentTriageStatus | null;
}

/** Admits a few more recent messages per active request. No model call. */
export async function discoverRecentMailTriage(db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.rpc("om_discover_email_recent_triage", { p_limit: RECENT_TRIAGE_OPEN_JOBS });
  if (error) throw new Error(error.message);
  const result = (data ?? {}) as { requests?: number; queued?: number };
  return { requests: Number(result.requests ?? 0), queued: Number(result.queued ?? 0) };
}
