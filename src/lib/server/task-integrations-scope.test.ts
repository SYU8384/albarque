import { describe, expect, it, vi } from "vitest";

/** Minimal thenable query-builder recording filter calls for assertions. */
function makeDb(rows: unknown[] = []) {
  const filters: Array<{ column: string; value: unknown }> = [];
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = chain;
  builder.not = chain;
  builder.order = chain;
  builder.limit = chain;
  builder.eq = (column: string, value: unknown) => {
    filters.push({ column, value });
    return builder;
  };
  builder.then = (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
    Promise.resolve({ data: rows, error: null }).then(resolve);
  return { db: { from: vi.fn(() => builder) }, filters };
}

vi.mock("./calendar-connector", () => ({
  getGoogleTasksAccessToken: vi.fn().mockResolvedValue(null),
  getGoogleCalendarAccessToken: vi.fn().mockResolvedValue(null)
}));

vi.mock("./google-calendar", () => ({
  deleteGoogleCalendarEvent: vi.fn(),
  deleteAlbarqueCalendarItemFromGoogle: vi.fn(),
  syncAlbarqueCalendarItemToGoogle: vi.fn()
}));

describe("task integration reconcile scoping", () => {
  it("scopes reconcileLinkedGoogleTasks to one user when a userId is passed", async () => {
    const { db, filters } = makeDb();
    vi.doMock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
    vi.resetModules();
    const { reconcileLinkedGoogleTasks } = await import("./task-integrations");

    await reconcileLinkedGoogleTasks(25, "user-1");
    expect(filters).toContainEqual({ column: "user_id", value: "user-1" });
  });

  it("keeps reconcileLinkedGoogleTasks global without a userId", async () => {
    const { db, filters } = makeDb();
    vi.doMock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
    vi.resetModules();
    const { reconcileLinkedGoogleTasks } = await import("./task-integrations");

    await reconcileLinkedGoogleTasks(50);
    expect(filters.find((filter) => filter.column === "user_id")).toBeUndefined();
  });

  it("scopes processCalendarDeleteOutbox to one user when a userId is passed", async () => {
    const { db, filters } = makeDb();
    vi.doMock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
    vi.resetModules();
    const { processCalendarDeleteOutbox } = await import("./task-integrations");

    await processCalendarDeleteOutbox(25, "user-2");
    expect(filters).toContainEqual({ column: "user_id", value: "user-2" });
  });

  it("keeps processCalendarDeleteOutbox global without a userId", async () => {
    const { db, filters } = makeDb();
    vi.doMock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
    vi.resetModules();
    const { processCalendarDeleteOutbox } = await import("./task-integrations");

    await processCalendarDeleteOutbox(100);
    expect(filters.find((filter) => filter.column === "user_id")).toBeUndefined();
  });
});
