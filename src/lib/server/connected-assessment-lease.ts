import type { createSupabaseAdmin } from "./supabase-admin";

type DB = ReturnType<typeof createSupabaseAdmin>;
type ClaimedAssessment = { id: string; lease_token: string; assessment_deadline_at?: string };

export type ConnectedAssessmentLease = {
 signal: AbortSignal;
 readonly inferenceStarted: boolean;
 beforeInference: () => Promise<void>;
 settle: (status: "succeeded" | "failed" | "pending", error: string, runAfter?: string, refund?: boolean) => Promise<boolean>;
};

export async function withConnectedAssessmentLease<T>(db: DB, job: ClaimedAssessment, workerSignal: AbortSignal | undefined,
 run: (lease: ConnectedAssessmentLease) => Promise<T>) {
 const remainingMs = Date.parse(job.assessment_deadline_at ?? "") - Date.now();
 if (!Number.isFinite(remainingMs) || remainingMs <= 0) throw new Error("UPDATES_ASSESSMENT_LEASE_LOST");
 const controller = new AbortController();
 const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(remainingMs, 240_000)), ...(workerSignal ? [workerSignal] : [])]);
 const keys = { p_id: job.id, p_token: job.lease_token };
 let stopped = false;
 let inferenceStarted = false;
 let heartbeat: ReturnType<typeof setTimeout> | undefined;

 async function renew(started: boolean) {
  signal.throwIfAborted();
  const { data, error } = await db.rpc("om_renew_connected_assessment", { ...keys, p_started: started })
   .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(3000)]));
  if (error || data !== true) controller.abort(new Error("UPDATES_ASSESSMENT_LEASE_LOST"));
  signal.throwIfAborted();
 }

 function scheduleHeartbeat() {
  if (stopped || signal.aborted) return;
  heartbeat = setTimeout(async () => {
   try {
    await renew(false);
    scheduleHeartbeat();
   } catch {
    controller.abort(new Error("UPDATES_ASSESSMENT_LEASE_LOST"));
   }
  }, 30_000);
 }

 const lease: ConnectedAssessmentLease = {
  signal,
  get inferenceStarted() { return inferenceStarted; },
  async beforeInference() {
   await renew(true);
   inferenceStarted = true;
  },
  async settle(status, error, runAfter, refund = false) {
   if (signal.aborted) return false;
   const response = await db.rpc("om_settle_connected_assessment", {
    ...keys, p_status: status, p_error: error, p_run_after: runAfter ?? null, p_refund: refund,
   }).abortSignal(AbortSignal.any([signal, AbortSignal.timeout(3000)]));
   if (response.error) throw new Error("UPDATES_ASSESSMENT_SETTLEMENT_UNAVAILABLE");
   return response.data === true;
  },
 };
 try {
  signal.throwIfAborted();
  scheduleHeartbeat();
  return await run(lease);
 } finally {
  stopped = true;
  clearTimeout(heartbeat);
 }
}
