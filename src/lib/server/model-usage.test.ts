import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmSnapshot } from "@/lib/llm-admin";
const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  rpc: vi.fn(),
  tables: [] as string[],
  inserts: [] as Array<{ table: string; value: Record<string, unknown> }>,
}));
vi.mock("./llm-admin-store", () => ({ getLlmSnapshot: mocks.snapshot }));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      mocks.tables.push(table);
      const q = {
        insert(value: Record<string, unknown>) { mocks.inserts.push({ table, value }); return q; },
        update() { return q; },
        delete() { return q; },
        eq() { return q; },
        then(resolve: (r: { data: null; error: null }) => unknown) { return Promise.resolve(resolve({ data: null, error: null })); },
      };
      return q;
    },
  }),
}));
import { summarizeUsage, type UsageActivityRow } from "./ai-usage";
import { callModel } from "./model-call";
import { anthropicStream, chatStream } from "./model-call/testing";

/*
 * A model call's cost, from the provider's reply to the usage page. The usage
 * is priced once, when the activity row is written; task spend and the usage
 * page both read that stored cost.
 */

// Hosted servers route only GPT-6 Luna; the desktop app routes whatever the person saved.
type Setup = { provider: string; modelKey: string; baseUrl: string; protocol: "anthropic" | "openai"; desktop?: boolean };
function snapshot({ provider, modelKey }: Setup): LlmSnapshot {
  const stamp = new Date().toISOString();
  return {
    connections: [{ id: "c-1", name: "Main", provider, account_scope: "shared", enabled: true, runtime_ref: "main", desired_version: 1, applied_version: 1,
      health: "working", checked_at: stamp, last_success_at: stamp, error_code: null, max_concurrency: 1 }],
    models: [{ id: "m-1", connection_id: "c-1", model_key: modelKey, name: modelKey, capabilities: ["json"], verified_at: stamp, verified_version: 1, enabled: true }],
    routes: [{ workflow: "chat", model_ids: ["m-1"], version: 1 }],
    activity: [], operations: [], blockedJobs: 0,
  } as LlmSnapshot;
}

async function run(setup: Setup, reply: Response) {
  mocks.snapshot.mockResolvedValue(snapshot(setup));
  vi.stubEnv("ALBARQUE_RUNTIME_URL", ""); vi.stubEnv("ALBARQUE_RUNTIME_TOKEN", ""); vi.stubEnv("ALBARQUE_DESKTOP", setup.desktop ? "1" : "");
  vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS", JSON.stringify({ main: { baseUrl: setup.baseUrl, apiKey: "k", protocol: setup.protocol } }));
  vi.stubGlobal("fetch", vi.fn(async () => reply));
  await callModel({
    workflow: "chat", userId: "owner", safeToRetry: true, capabilities: ["json"],
    taskAttribution: { taskKind: "email_draft", taskId: "draft-1" },
    messages: [{ role: "user", content: "Draft a reply" }],
    read: () => ({ value: "ok", valid: true }),
  });
  const row = mocks.inserts.find(write => write.table === "llm_request_activity")?.value;
  expect(row).toBeDefined();
  const spend = mocks.rpc.mock.calls.find(([name]) => name === "om_record_task_spend_step")?.[1];
  const page = summarizeUsage({
    rows: [{ ...row, created_at: "2026-12-08T09:00:00.000Z" } as unknown as UsageActivityRow],
    models: [{ id: "m-1", model_key: setup.modelKey, name: setup.modelKey, connection_id: "c-1" }],
    connections: [{ id: "c-1", provider: setup.provider, name: "Main", runtime_ref: "main" }],
    days: 7, since: new Date("2026-12-01T00:00:00.000Z"),
  });
  return { row: row!, spend, page };
}

beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: "lease", error: null });
  mocks.tables.length = 0;
  mocks.inserts.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the cost of a model call", () => {
  it("prices an Anthropic reply with cache reads and writes once, and the usage page shows that cost", async () => {
    // Claude Opus 5.5 list prices per million: $4 input, $0.20 cache read, $5 cache write, $20 output.
    // 1,000 × 4 + 100,000 × 0.2 + 2,000 × 5 + 500 × 20 = $44,000 per million = $0.044.
    const { row, spend, page } = await run(
      { provider: "anthropic", modelKey: "claude-opus-5-5", baseUrl: "https://api.anthropic.com/v1", protocol: "anthropic", desktop: true },
      anthropicStream([{ type: "text", text: "Thanks, I'll send it." }], { usage: { input_tokens: 1000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2000, output_tokens: 500 } }),
    );
    expect(row).toMatchObject({ outcome: "success", input_tokens: 103_000, output_tokens: 500, cost_nano_usd: 44_000_000, cost_source: "catalog" });
    expect(spend).toMatchObject({ p_nano_usd: 44_000_000, p_priced_calls: 1, p_unknown_calls: 0, p_cached_input_tokens: 100_000, p_pricing_version: null });
    expect(page.totals).toMatchObject({ calls: 1, unpricedCalls: 0 });
    expect(page.totals.costUsd).toBeCloseTo(0.044, 9);
  });

  it("counts a model on this computer as free without reading the saved provider's settings", async () => {
    const { row, spend, page } = await run(
      { provider: "ollama", modelKey: "qwen4:8b", baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai", desktop: true },
      chatStream({ text: "ok" }, { usage: { prompt_tokens: 5000, completion_tokens: 400 } }),
    );
    expect(row).toMatchObject({ cost_nano_usd: 0, cost_source: "local" });
    expect(spend).toMatchObject({ p_nano_usd: 0, p_priced_calls: 1, p_unknown_calls: 0 });
    expect(page.totals).toMatchObject({ costUsd: 0, unpricedCalls: 0 });
    expect(mocks.tables).not.toContain("local_ai_credentials");
  });

  it("leaves a model with no known price unpriced rather than free", async () => {
    const { row, spend, page } = await run(
      { provider: "openai-compatible", modelKey: "mystery-1", baseUrl: "https://models.example.com/v1", protocol: "openai", desktop: true },
      chatStream({ text: "ok" }, { usage: { prompt_tokens: 5000, completion_tokens: 400 } }),
    );
    expect(row).toMatchObject({ input_tokens: 5000, output_tokens: 400, cost_nano_usd: null, cost_source: "unpriced" });
    expect(spend).toMatchObject({ p_nano_usd: 0, p_priced_calls: 0, p_unknown_calls: 1 });
    expect(page.totals).toMatchObject({ costUsd: 0, unpricedCalls: 1 });
  });

  it("prices GPT-6 Luna from its published table and records that table's version", async () => {
    const { row, spend } = await run(
      { provider: "openai", modelKey: "gpt-6-luna", baseUrl: "https://api.openai.com/v1", protocol: "openai" },
      chatStream({ text: "ok" }, { usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } } }),
    );
    expect(row).toMatchObject({ cost_source: "luna", cost_nano_usd: expect.any(Number) });
    expect(row.cost_nano_usd).toBeGreaterThan(0);
    expect(spend).toMatchObject({ p_nano_usd: row.cost_nano_usd, p_pricing_version: expect.any(Number) });
  });
});

describe("rows written before costs were stored", () => {
  const old = (patch: Partial<UsageActivityRow>): UsageActivityRow => ({
    created_at: "2026-12-05T10:00:00.000Z", workflow: "chat", outcome: "success", input_tokens: 1_000_000, output_tokens: 0,
    model_id: "m-1", connection_id: "c-1", context_ids: null, usage_details: null, ...patch,
  });
  const page = (rows: UsageActivityRow[], connection: { provider: string; runtime_ref?: string }, modelKey: string, local?: { baseUrl: string; model: string }) =>
    summarizeUsage({
      rows, days: 30, since: new Date("2026-11-06T00:00:00.000Z"), local,
      models: [{ id: "m-1", model_key: modelKey, name: modelKey, connection_id: "c-1" }],
      connections: [{ id: "c-1", name: "Saved", ...connection }],
    });

  it("discount cache reads wherever the caller stored the count", () => {
    const anthropic = { provider: "anthropic" };
    const fresh = page([old({})], anthropic, "claude-opus-5-5").totals.costUsd;
    expect(fresh).toBeGreaterThan(0);
    for (const usage_details of [
      { cost_cached_tokens: 800_000 },
      { cached_tokens: 800_000 },
      { cache_read_input_tokens: 800_000 },
      { prompt_tokens_details: { cached_tokens: 800_000 } },
      { input_tokens_details: { cached_tokens: 800_000 } },
    ]) {
      expect(page([old({ usage_details })], anthropic, "claude-opus-5-5").totals.costUsd).toBeLessThan(fresh);
    }
  });

  it("are free when they ran on the provider saved at a loopback address", () => {
    const saved = { provider: "openai-compatible", runtime_ref: "local-ai" };
    expect(page([old({})], saved, "mystery-1", { baseUrl: "http://127.0.0.1:8080/v1", model: "mystery-1" }).totals)
      .toMatchObject({ costUsd: 0, unpricedCalls: 0 });
    // Another model on that connection may have been served elsewhere, so it stays unpriced.
    expect(page([old({})], saved, "other-1", { baseUrl: "http://127.0.0.1:8080/v1", model: "mystery-1" }).totals)
      .toMatchObject({ unpricedCalls: 1 });
  });
});
