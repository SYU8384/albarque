import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ user: null as null | Record<string, unknown>, global: null as null | Record<string, unknown> }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from(table: string) {
  const key = table === "workspace_settings" ? "user" : "global"; let patch: any, insert = false; const filters: Array<[string, unknown]> = [];
  const q: any = { select: () => q, eq: (name: string, value: unknown) => { filters.push([name, value]); return q; }, is: (name: string, value: unknown) => { filters.push([name, value]); return q; }, update: (value: any) => { patch = value; return q; }, insert: (value: any) => { patch = value; insert = true; return q; } };
  q.maybeSingle = async () => {
    if (insert && state[key]) return { data: null, error: { code: "23505", message: "duplicate" } };
    const match = insert || state[key] && filters.every(([name, value]) => state[key]![name] === value);
    if (patch && match) state[key] = { ...state[key], ...patch };
    return { data: match ? structuredClone(state[key]) : null, error: null };
  }; return q;
} }) }));
import { claimTaskReconcileBackstop, claimUserTaskReconcile, shouldReconcileTasks } from "./task-reconcile-throttle";
beforeEach(() => { state.user = { user_id: "owner", tasks_reconciled_at: null }; state.global = null; });
it("enforces the interval", () => {
  expect(shouldReconcileTasks({ now: 1000000, lastReconciledAt: 999999 })).toBe(false);
  expect(shouldReconcileTasks({ now: 1000000, lastReconciledAt: null })).toBe(true);
});
it("admits one of two concurrent user claims", async () => {
  expect(await Promise.all([claimUserTaskReconcile("owner"), claimUserTaskReconcile("owner")])).toEqual([true, false]);
});
it("does not claim a missing settings row", async () => { state.user = null; expect(await claimUserTaskReconcile("owner")).toBe(false); });
it("admits one global initial insert and one stale compare-and-set", async () => {
  const now = Date.parse("2026-11-04T00:00:00Z");
  expect(await Promise.all([claimTaskReconcileBackstop(now), claimTaskReconcileBackstop(now)])).toEqual([true, false]);
  expect(await claimTaskReconcileBackstop(now + 1000)).toBe(false);
  expect(await Promise.all([claimTaskReconcileBackstop(now + 86400000), claimTaskReconcileBackstop(now + 86400000)])).toEqual([true, false]);
});
