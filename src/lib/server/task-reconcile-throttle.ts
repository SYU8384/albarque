import { createSupabaseAdmin } from "./supabase-admin";

const USER_RECONCILE_INTERVAL_MS = 15 * 60 * 1000;
const BACKSTOP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const BACKSTOP_JOB_KEY = "task_reconcile_backstop";

export function shouldReconcileTasks({
  now,
  lastReconciledAt,
  intervalMs = USER_RECONCILE_INTERVAL_MS
}: { now: number; lastReconciledAt?: number | null; intervalMs?: number }) {
  return !lastReconciledAt || now - lastReconciledAt >= intervalMs;
}

/**
 * Claims the per-user activity reconcile slot. The timestamp is written before
 * the reconcile runs so concurrent Work page loads cannot stampede Google; a
 * failed pass simply becomes eligible again after the interval.
 */
export async function claimUserTaskReconcile(userId: string, now = Date.now()): Promise<boolean> {
  const db = createSupabaseAdmin({ typed: true });
  const { data, error } = await db
    .from("workspace_settings")
    .select("tasks_reconciled_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;
  const observed = data.tasks_reconciled_at;
  if (!shouldReconcileTasks({ now, lastReconciledAt: observed ? Date.parse(observed) : null })) return false;
  let claim = db.from("workspace_settings").update({ tasks_reconciled_at: new Date(now).toISOString() }).eq("user_id", userId);
  claim = observed ? claim.eq("tasks_reconciled_at", observed) : claim.is("tasks_reconciled_at", null);
  const { data: owned, error: updateError } = await claim.select("user_id").maybeSingle();
  if (updateError) throw new Error(updateError.message);
  return Boolean(owned);
}

/**
 * Claims the daily global backstop slot using the runtime_job_state row for
 * `task_reconcile_backstop`.
 */
export async function claimTaskReconcileBackstop(now = Date.now()): Promise<boolean> {
  const db = createSupabaseAdmin({ typed: true });
  const { data, error } = await db
    .from("runtime_job_state")
    .select("last_ran_at")
    .eq("job_key", BACKSTOP_JOB_KEY)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const stamp = new Date(now).toISOString();
  if (!data) {
    const { data: inserted, error: insertError } = await db.from("runtime_job_state").insert({ job_key: BACKSTOP_JOB_KEY, last_ran_at: stamp, updated_at: stamp }).select("job_key").maybeSingle();
    if (insertError?.code === "23505") return false;
    if (insertError) throw new Error(insertError.message);
    return Boolean(inserted);
  }
  if (!shouldReconcileTasks({ now, lastReconciledAt: data.last_ran_at ? Date.parse(data.last_ran_at) : null, intervalMs: BACKSTOP_INTERVAL_MS })) return false;
  let claim = db.from("runtime_job_state").update({ last_ran_at: stamp, updated_at: stamp }).eq("job_key", BACKSTOP_JOB_KEY);
  claim = data.last_ran_at ? claim.eq("last_ran_at", data.last_ran_at) : claim.is("last_ran_at", null);
  const { data: owned, error: updateError } = await claim.select("job_key").maybeSingle();
  if (updateError) throw new Error(updateError.message);
  return Boolean(owned);
}
