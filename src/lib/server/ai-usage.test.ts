import { describe, expect, it, vi } from "vitest";
import { cachedInputTokens, getAiUsage, parseUsagePeriod, summarizeUsage, type UsageActivityRow } from "./ai-usage";

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));

const models = [
  { id: "m-priced", model_key: "gpt-x", name: "GPT X", connection_id: "c-1" },
  { id: "m-unknown", model_key: "mystery-1", name: "Mystery", connection_id: "c-2" },
];
const connections = [{ id: "c-1", provider: "test", name: "Test AI" }, { id: "c-2", provider: "elsewhere", name: "Elsewhere" }];

vi.mock("./ai-pricing", () => ({
  modelPrice: (_provider: string, key: string) => (key === "gpt-x" ? { input: 1, output: 4 } : null),
  callCostUsd: (price: { input: number; output: number }, usage: { inputTokens: number; outputTokens: number }) =>
    (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000,
}));

const row = (patch: Partial<UsageActivityRow>): UsageActivityRow => ({
  created_at: "2026-12-05T10:00:00.000Z", workflow: "chat", outcome: "success", input_tokens: 0, output_tokens: 0,
  model_id: "m-priced", connection_id: "c-1", context_ids: null, usage_details: null, ...patch,
});

describe("summarizeUsage", () => {
  const rows = [
    row({ created_at: "2026-12-06T09:00:00.000Z", input_tokens: 1_000_000, output_tokens: 250_000, context_ids: { taskKind: "email_draft", taskId: "draft-1" } }),
    row({ created_at: "2026-12-06T08:59:00.000Z", input_tokens: 500_000, output_tokens: 0, outcome: "invalid_output", context_ids: { taskKind: "email_draft", taskId: "draft-1" } }),
    row({ created_at: "2026-12-05T12:00:00.000Z", model_id: "m-unknown", connection_id: "c-2", input_tokens: 10, output_tokens: 5, context_ids: { taskKind: "email_triage", taskId: "msg-1" } }),
    // Stopped before it reached the model: no tokens, no cost, still priced.
    row({ created_at: "2026-12-05T11:00:00.000Z", model_id: "m-unknown", connection_id: "c-2", outcome: "capacity_wait", input_tokens: null, output_tokens: null, context_ids: { taskKind: "chat_run", taskId: "run-1" } }),
  ];
  const summary = summarizeUsage({ rows, models, connections, days: 30, since: new Date("2026-11-06T00:00:00.000Z") });

  it("adds up tokens and cost, keeping unpriced calls apart", () => {
    expect(summary.totals).toEqual({ calls: 4, failedCalls: 2, inputTokens: 1_500_010, outputTokens: 250_005, costUsd: 2.5, unpricedCalls: 1 });
  });

  it("groups calls into tasks, newest first", () => {
    expect(summary.tasks.map((task) => [task.kind, task.calls, task.costUsd, task.unpricedCalls])).toEqual([
      ["email_draft", 2, 2.5, 0],
      ["email_triage", 1, 0, 1],
      ["chat_run", 1, 0, 0],
    ]);
    expect(summary.tasks[0]).toMatchObject({ startedAt: "2026-12-06T08:59:00.000Z", endedAt: "2026-12-06T09:00:00.000Z", failedCalls: 1, models: ["GPT X"] });
  });

  it("totals each model and each day", () => {
    expect(summary.models.map((model) => [model.model, model.provider, model.calls])).toEqual([["GPT X", "Test AI", 2], ["Mystery", "Elsewhere", 2]]);
    expect(summary.daily).toEqual([
      { date: "2026-12-05", tokens: 15, costUsd: 0, calls: 2 },
      { date: "2026-12-06", tokens: 1_750_000, costUsd: 2.5, calls: 2 },
    ]);
  });
});

describe("cachedInputTokens", () => {
  it("reads the cached count wherever the provider put it", () => {
    expect(cachedInputTokens({ prompt_tokens_details: { cached_tokens: 40 } })).toBe(40);
    expect(cachedInputTokens({ cache_read_input_tokens: 12 })).toBe(12);
    expect(cachedInputTokens({ input_tokens_details: { cached_tokens: 7 } })).toBe(7);
    expect(cachedInputTokens(null)).toBe(0);
  });
});

describe("parseUsagePeriod", () => {
  it("accepts 7, 30 or 90 days and otherwise uses 30", () => {
    expect(parseUsagePeriod("7")).toBe(7);
    expect(parseUsagePeriod("90")).toBe(90);
    expect(parseUsagePeriod("365")).toBe(30);
    expect(parseUsagePeriod(null)).toBe(30);
  });
});

describe("getAiUsage", () => {
  function fakeDb(tables: Record<string, unknown[]>) {
    const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
    const from = (table: string) => {
      const query: Record<string, unknown> = {};
      for (const op of ["select", "or", "gte", "order", "limit", "in"]) {
        query[op] = (...args: unknown[]) => { calls.push({ table, op, args }); return query; };
      }
      query.then = (resolve: (value: unknown) => unknown) => resolve({ data: tables[table] ?? [], error: null });
      return query;
    };
    return { db: { from } as never, calls };
  }

  it("reads the owner's calls and background calls in the period", async () => {
    const { db, calls } = fakeDb({
      llm_request_activity: [row({ input_tokens: 1_000_000, output_tokens: 0 })],
      llm_models: models, llm_connections: connections,
    });
    const usage = await getAiUsage("00000000-0000-4000-8000-000000000001", 7, db, new Date("2026-12-07T00:00:00.000Z"));
    expect(usage.totals.costUsd).toBe(1);
    expect(usage.since).toBe("2026-11-30T00:00:00.000Z");
    expect(calls).toContainEqual({ table: "llm_request_activity", op: "or", args: ["user_id.eq.00000000-0000-4000-8000-000000000001,user_id.is.null"] });
    expect(calls).toContainEqual({ table: "llm_request_activity", op: "gte", args: ["created_at", "2026-11-30T00:00:00.000Z"] });
  });

  it("reads only the user's own calls on a shared server", async () => {
    const { db, calls } = fakeDb({});
    const usage = await getAiUsage("user-2", 30, db);
    expect(usage.totals.calls).toBe(0);
    expect(calls).toContainEqual({ table: "llm_request_activity", op: "or", args: ["user_id.eq.user-2"] });
    expect(calls.some((call) => call.table === "llm_models")).toBe(false);
  });
});

describe("cache counts from the cost meter", () => {
  it("are read back for the estimate", () => {
    expect(cachedInputTokens({ cost_cached_tokens: 30 })).toBe(30);
  });
});
