import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ grant: vi.fn(), event: vi.fn() }));
vi.mock("./new-account-trial", () => ({ grantNewAccountTrial: mocks.grant }));
vi.mock("./product-activity", () => ({ recordProductEvent: mocks.event }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("tests pass a db"); } }));
import { ensureWorkspaceForUser } from "./workspace-store";

/** A chainable fake: reads find nothing, writes succeed and are recorded. */
function fakeDb(existingSettings: boolean) {
  const writes: { table: string; op: string; value: unknown }[] = [];
  const from = (table: string) => {
    const result = { data: [] as unknown, error: null };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "limit", "in", "or", "delete", "update"]) builder[method] = () => builder;
    for (const op of ["upsert", "insert"]) builder[op] = (value: unknown) => { writes.push({ table, op, value }); return builder; };
    builder.maybeSingle = async () => ({ data: table === "workspace_settings" && existingSettings ? { user_id: "owner" } : null, error: null });
    builder.single = async () => ({ data: { id: "thread-1" }, error: null });
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return builder;
  };
  return { db: { from, rpc: vi.fn(async (): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: true, error: null })) }, writes };
}

describe("new account bootstrap", () => {
  beforeEach(() => { mocks.grant.mockReset().mockResolvedValue(true); mocks.event.mockReset().mockResolvedValue(undefined); });
  it("starts a new account on Today, grants its trial and records the sign-up", async () => {
    const { db, writes } = fakeDb(false);
    await ensureWorkspaceForUser("owner", db as never);
    expect(db.rpc).toHaveBeenCalledWith("om_bootstrap_workspace", expect.objectContaining({
      p_user_id: "owner",
      p_payload: expect.objectContaining({
        settings: expect.objectContaining({ user_id: "owner", startup_destination: "today" }),
        connectors: expect.any(Array),
        notes: expect.any(Array)
      })
    }));
    expect(writes).toEqual([]);
    expect(mocks.grant).toHaveBeenCalledWith("owner", db);
    expect(mocks.event).toHaveBeenCalledWith("owner", "account_created", db);
  });
  it("surfaces a bootstrap failure without granting a trial or recording activation", async () => {
    const { db } = fakeDb(false);
    db.rpc.mockResolvedValueOnce({ data: null, error: { message: "bootstrap failed" } });

    await expect(ensureWorkspaceForUser("owner", db as never)).rejects.toThrow("bootstrap failed");
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });
  it("does nothing for an existing workspace", async () => {
    const { db, writes } = fakeDb(true);
    await ensureWorkspaceForUser("owner", db as never);
    expect(writes).toEqual([]);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });
});
