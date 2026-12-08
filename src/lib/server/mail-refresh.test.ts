// @vitest-environment node
import { expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ wake: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
vi.mock("./background-drain/runner", () => ({ wakeBackgroundDrainQueue: m.wake }));
import { requestMailRefresh } from "./mail-refresh";

function db(rows: unknown[]) {
  const calls: unknown[][] = [];
  const query: Record<string, unknown> = {};
  for (const method of ["update", "eq", "neq", "select"]) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve);
  return { db: { from: () => query } as never, calls };
}

it("makes the user's connected accounts due now and wakes mail sync", async () => {
  const { db: client, calls } = db([{ id: "a" }, { id: "b" }]);
  expect(await requestMailRefresh("owner", client)).toEqual({ accounts: 2 });
  expect(calls).toContainEqual(["update", { last_sync_at: null, retry_at: null }]);
  expect(calls).toContainEqual(["eq", "user_id", "owner"]);
  expect(m.wake).toHaveBeenCalledWith("mail-sync");
});

it("doesn't wake anything without a connected account", async () => {
  m.wake.mockClear();
  const { db: client } = db([]);
  expect(await requestMailRefresh("owner", client)).toEqual({ accounts: 0 });
  expect(m.wake).not.toHaveBeenCalled();
});
