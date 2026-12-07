import { afterEach, expect, it, vi } from "vitest";
import { withConnectedAssessmentLease } from "./connected-assessment-lease";
import type { createSupabaseAdmin } from "./supabase-admin";

type DB = ReturnType<typeof createSupabaseAdmin>;
afterEach(() => vi.useRealTimers());

it("renews in-progress work, aborts after losing ownership, and avoids a late settlement", async () => {
 vi.useFakeTimers();
 let held = true;
 const rpc = vi.fn(() => ({ abortSignal: async () => ({ data: held, error: null }) }));
 const db = { rpc } as unknown as DB;
 const job = { id: "candidate", lease_token: "lease", assessment_deadline_at: new Date(Date.now() + 240_000).toISOString() };
 const work = Promise.withResolvers<void>();
 const signal = Promise.withResolvers<AbortSignal>();
 const result = withConnectedAssessmentLease(db, job, undefined, async lease => {
  signal.resolve(lease.signal);
  await lease.beforeInference();
  await work.promise;
  return lease.settle("failed", "fixture");
 });
 const active = await signal.promise;
 await vi.advanceTimersByTimeAsync(30_000);
 expect(active.aborted).toBe(false);
 expect(rpc).toHaveBeenNthCalledWith(1, "om_renew_connected_assessment", { p_id: job.id, p_token: job.lease_token, p_started: true });
 expect(rpc).toHaveBeenNthCalledWith(2, "om_renew_connected_assessment", { p_id: job.id, p_token: job.lease_token, p_started: false });
 held = false;
 await vi.advanceTimersByTimeAsync(30_000);
 expect(active.aborted).toBe(true);
 work.resolve();
 expect(await result).toBe(false);
 await vi.advanceTimersByTimeAsync(60_000);
 expect(rpc).toHaveBeenCalledTimes(3);
});
