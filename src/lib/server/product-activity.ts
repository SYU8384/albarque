import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * First-run measurement (plan: day-one payoff). Records event names, the user and the time only,
 * never mail content. Recording never fails the action that triggered it.
 */
export type ProductEventKind = "account_created" | "mailbox_connected" | "recent_sort_requested";

type Db = Pick<SupabaseClient, "rpc">;

/** Once-per-account events; repeats are ignored by the database. */
export async function recordProductEvent(userId: string, kind: ProductEventKind, db: Db = createSupabaseAdmin()) {
  try {
    const { error } = await db.rpc("om_record_product_event", { p_user: userId, p_kind: kind });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.warn("[product-activity] could not record event", { kind, message: error instanceof Error ? error.message : String(error) });
  }
}

/** One row per user per UTC day; keeps the first time that day Today showed mail rows. */
export async function recordTodayVisit(userId: string, mailRows: boolean, db: Db = createSupabaseAdmin()) {
  const { error } = await db.rpc("om_record_today_visit", { p_user: userId, p_mail_rows: mailRows });
  if (error) throw new Error(error.message);
}

export type ActivationRow = {
  userId: string;
  email: string | null;
  createdAt: string;
  connectedAt: string | null;
  sortRequestedAt: string | null;
  firstMailRowsAt: string | null;
  visitDays: number;
  week2VisitDays: number;
  proposalsAccepted: number;
  proposalsDismissed: number;
};

export type ActivationSummary = {
  accounts: number;
  connected: number;
  reachedMailRows: number;
  /** Median minutes from connecting mail to the first Today mail row. */
  medianMinutesToFirstRows: number | null;
  proposalsAccepted: number;
  proposalsDismissed: number;
  /** Accounts at least 14 days old, and how many of them opened Today on 3+ days in week 2. */
  week2Eligible: number;
  week2Returned: number;
};

export async function getActivationMetrics(since: Date, db: Db = createSupabaseAdmin(), now = new Date()) {
  const { data, error } = await db.rpc("om_activation_metrics", { p_since: since.toISOString() });
  if (error) throw new Error(error.message);
  const rows = (Array.isArray(data) ? data : []) as ActivationRow[];
  return { rows, summary: summarizeActivation(rows, now) };
}

export function summarizeActivation(rows: ActivationRow[], now = new Date()): ActivationSummary {
  const minutes = rows.flatMap(row => row.connectedAt && row.firstMailRowsAt
    ? [Math.max(0, (Date.parse(row.firstMailRowsAt) - Date.parse(row.connectedAt)) / 60_000)] : []).sort((a, b) => a - b);
  const middle = Math.floor(minutes.length / 2);
  const median = minutes.length === 0 ? null
    : minutes.length % 2 ? minutes[middle] : (minutes[middle - 1] + minutes[middle]) / 2;
  const eligible = rows.filter(row => now.getTime() - Date.parse(row.createdAt) >= 14 * 86_400_000);
  return {
    accounts: rows.length,
    connected: rows.filter(row => row.connectedAt).length,
    reachedMailRows: rows.filter(row => row.firstMailRowsAt).length,
    medianMinutesToFirstRows: median === null ? null : Math.round(median),
    proposalsAccepted: rows.reduce((sum, row) => sum + Number(row.proposalsAccepted || 0), 0),
    proposalsDismissed: rows.reduce((sum, row) => sum + Number(row.proposalsDismissed || 0), 0),
    week2Eligible: eligible.length,
    week2Returned: eligible.filter(row => Number(row.week2VisitDays) >= 3).length,
  };
}
