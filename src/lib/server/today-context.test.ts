// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ calendar: vi.fn(), db: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: m.db }));
vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: m.calendar }));
import { readTodayContext } from "./today-context";
const id = "10000000-0000-4000-8000-000000000001";
const filters: unknown[][] = [];
let rows: Record<string, unknown[]>;
beforeEach(() => {
  filters.length = 0;
  rows = { workspace_plans: [{ id, title: "Current paper", status: "active", summary: "Results revised", project_context: { status: "Your turn", nextStep: "Review table", rawMessage: "PRIVATE" }, correspondence: { handoff: { status: "Your turn", nextStep: "Review table" }, emails: [{ body: "PRIVATE" }] } }], workspace_calendar_items: [], email_messages: [{ id, subject: "Earlier request", received_at: "2026-06-20", triage_summary: "Receipt was confirmed in a subsequent reply.", triage_suggested_action: "No further reply", triage_due_at: "2026-06-20", triage_priority: "high", triage_queue: "fyi", text_body: "PRIVATE", thread: [{ body: "PRIVATE" }] }] };
  m.db.mockReturnValue({ from: (table: string) => {
    const query = { select: () => query, eq: (...args: unknown[]) => { filters.push([table, ...args]); return query; }, in: () => query, gte: () => query, lt: () => query, or: () => query, limit: () => query,
      then: (resolve: (value: unknown) => void) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve) };
    return query;
  } });
  m.calendar.mockResolvedValue([{ title: "Meeting", startsAt: "2026-11-07T09:00:00Z", location: "PRIVATE", organizer: "PRIVATE" }]);
});
it("resolves canonical evidence under the owner and exports brief assessments only", async () => {
  const result = await readTodayContext("owner", { day: "2026-11-07", sources: [{ key: "p", kind: "project", id }, { key: "e", kind: "email", id }], selectedKey: "p" }, "Asia/Tokyo");
  expect(filters.filter(row => row[1] === "user_id").every(row => row[2] === "owner")).toBe(true);
  expect(filters).toContainEqual(["email_messages", "user_id", "owner"]);
  expect(result.selectedKey).toBe("p");
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  expect(JSON.stringify(result)).toContain("Receipt was confirmed");
  expect(result.sources[0].title).toBe("Current paper");
});
it("does not treat inaccessible or failed email context as proof that the day is quiet", async () => {
  rows.email_messages = [];
  const result = await readTodayContext("owner", { day: "2026-11-07", sources: [{ key: "e", kind: "email", id }] }, "UTC");
  expect(result.sources).toEqual([]); expect(result.incomplete).toBe(true);
});

it("starts independent Today evidence and calendar reads before any source completes", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started: string[] = [];
  m.calendar.mockImplementation(async () => { started.push("google"); await gate; return []; });
  m.db.mockReturnValue({ from: (table: string) => {
    const query = { select: () => query, eq: () => query, in: () => query, lt: () => query, or: () => query, limit: () => query,
      then: (resolve: (value: unknown) => void) => { started.push(table); return gate.then(() => ({ data: rows[table] ?? [], error: null })).then(resolve); } };
    return query;
  } });
  const pending = readTodayContext("owner", { day: "2026-11-07", sources: [
    { key: "p", kind: "project", id }, { key: "t", kind: "task", id },
    { key: "e", kind: "email", id },
  ] }, "UTC");
  try {
    for (let step = 0; step < 20; step++) await Promise.resolve();
    expect([...started].sort()).toEqual(["workspace_plans", "workspace_project_milestones", "workspace_tasks", "email_messages", "workspace_calendar_items", "google"].sort());
  } finally { release(); await pending; }
});

it("keeps successful evidence and marks context incomplete when a source or provider fails", async () => {
  m.calendar.mockRejectedValue(new Error("provider unavailable"));
  m.db.mockReturnValue({ from: (table: string) => {
    const query = { select: () => query, eq: () => query, in: () => query, lt: () => query, or: () => query, limit: () => query,
      then: (resolve: (value: unknown) => void) => Promise.resolve(table === "workspace_plans"
        ? { data: null, error: { message: "query failed" } }
        : { data: rows[table] ?? [], error: null }).then(resolve) };
    return query;
  } });
  const result = await readTodayContext("owner", { day: "2026-11-07", sources: [{ key: "p", kind: "project", id }, { key: "e", kind: "email", id }] }, "UTC");
  expect(result.incomplete).toBe(true);
  expect(result.sources.map(source => source.key)).toEqual(["e"]);
  expect(result.schedule).toEqual([]);
});
