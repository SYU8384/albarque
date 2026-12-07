import { beforeEach, describe, it, expect, vi } from "vitest";
const state = vi.hoisted(() => ({ operations: [] as string[], rows: [] as Record<string, unknown>[] }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({
  rpc: (name: string, args: { p_user_id: string; p_categories: string[] }) => {
    state.operations.push(`rpc:${name}:${args.p_user_id}:${args.p_categories.join(",")}`);
    return query(state.rows.filter(row => row.user_id === args.p_user_id && args.p_categories.some(id => (row.categories as string[]).includes(id))));
  },
  from: (table: string) => query(table === "email_messages" ? state.rows : [])
}) }));
function query(initial: Record<string, unknown>[]) {
  let rows = initial;
  const builder = {
    select: () => builder,
    eq: (key: string, value: unknown) => { state.operations.push(`eq:${key}`); rows = rows.filter(row => row[key] === value); return builder; },
    neq: (key: string, value: unknown) => { rows = rows.filter(row => row[key] !== value); return builder; },
    gte: (key: string, value: string) => { state.operations.push(`gte:${key}`); rows = rows.filter(row => String(row[key]) >= value); return builder; },
    lte: (key: string, value: string) => { rows = rows.filter(row => String(row[key]) <= value); return builder; },
    in: () => builder,
    order: () => builder,
    limit: (limit: number) => { state.operations.push(`limit:${limit}`); rows = rows.slice(0, limit); return builder; },
    then: (resolve: (result: { data: Record<string, unknown>[] }) => unknown) => Promise.resolve({ data: rows }).then(resolve)
  };
  return builder;
}
import { loadEmailSummarySourceItems } from "./email-summaries";
beforeEach(() => { state.operations = []; state.rows = []; });
describe("briefing source query", () => {
  it("filters owner/category/date before the 80-message limit, excluding Amazon outside Hollin", async () => {
    const row = { sender: "prof@example.com", subject: "Research", user_id: "owner", direction: "incoming", triage_queue: "needs_reply", received_at: "2026-10-13", categories: ["hollin"], text_body: "Evidence".repeat(1000) };
    state.rows = [...Array.from({ length: 85 }, (_, index) => ({ ...row, id: `amazon-${index}`, categories: ["shopping"] })), { ...row, id: "hollin", categories: ["hollin", "other"] }, { ...row, id: "other-owner", user_id: "someone" }, { ...row, id: "old", received_at: "2026-01-01" }];
    const result = await loadEmailSummarySourceItems("owner", "2026-10-01", "all_recent", ["hollin"]);
    expect(result.map(item => item.messageId)).toEqual(["hollin"]);
    expect(result[0].bodyText).toHaveLength(1500);
    expect(state.operations[0]).toBe("rpc:om_inbox_category_messages:owner:hollin");
    expect(state.operations.indexOf("gte:received_at")).toBeLessThan(state.operations.indexOf("limit:80"));
  });
  it("returns no sources for an empty category without broadening selection", async () => {
    expect(await loadEmailSummarySourceItems("owner", "2026-10-01", "all_recent", ["hollin"])).toEqual([]);
  });
});

it("includes a newly imported older message in incremental coverage and excludes later arrivals", async () => {
  const base = { sender: "person@example.com", subject: "Request", user_id: "owner", direction: "incoming", triage_queue: "needs_reply", received_at: "2026-01-01", text_body: "Please reply" };
  state.rows = [{ ...base, id: "imported", processed_at: "2026-11-04T09:00:10Z" }, { ...base, id: "later", processed_at: "2026-11-04T09:02:00Z" }];
  const result = await loadEmailSummarySourceItems("owner", "2026-11-04T09:00:00Z", "actionable_since_last", [], "2026-11-04T09:01:00Z", true);
  expect(result.map(item => item.messageId)).toEqual(["imported"]);
});
