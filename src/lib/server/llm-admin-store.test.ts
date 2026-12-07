import { beforeEach, expect, it, vi } from "vitest";
import { planLlmCandidates } from "../llm-routing";
import type { LlmSnapshot } from "../llm-admin";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  writes: [] as Array<{ table: string; value: unknown; filters: Array<unknown[]>; not?: unknown[] }>,
  gateway: vi.fn(),
  connection: {} as Record<string, unknown>,
  model: {} as Record<string, unknown>,
}));

vi.mock("./llm-gateway", () => ({
  llmGateway: mocks.gateway,
  llmGatewayErrorCode: (value: unknown) =>
    ["authentication_failed", "insufficient_balance", "rate_limited", "unreachable", "invalid_output"].includes(String(value))
      ? value
      : undefined,
  LlmGatewayError: class LlmGatewayError extends Error {
    constructor(message: string, public uncertain = false, public code?: string) {
      super(message);
    }
  },
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: (name: string, args?: unknown) => mocks.rpc(name, args),
    from: (table: string) => {
      const entry: { table: string; value: unknown; filters: Array<unknown[]>; not?: unknown[] } = {
        table,
        value: null,
        filters: [],
      };
      const query = {
        select: () => query,
        order: () => query,
        update: (value: unknown) => {
          entry.value = value;
          mocks.writes.push(entry);
          return query;
        },
        insert: (value: unknown) => {
          entry.value = value;
          mocks.writes.push(entry);
          return query;
        },
        upsert: (value: unknown) => {
          entry.value = value;
          mocks.writes.push(entry);
          return query;
        },
        delete: () => {
          entry.value = "delete";
          mocks.writes.push(entry);
          return query;
        },
        eq: (...args: unknown[]) => {
          entry.filters.push(args);
          return query;
        },
        in: () => query,
        is: () => query,
        lt: () => query,
        limit: () => query,
        not: (...args: unknown[]) => {
          entry.not = args;
          return query;
        },
        maybeSingle: () => Promise.resolve({ data: table === "llm_connections" ? mocks.connection : mocks.model, error: null }),
        single: () => Promise.resolve({ data: table === "llm_connections" ? mocks.connection : mocks.model, error: null }),
        then: (resolve: (value: { data: unknown; error: null }) => unknown) =>
          Promise.resolve(resolve({
            data: table === "llm_connections" ? [mocks.connection] : table === "llm_models" ? [mocks.model] : [],
            error: null,
          })),
      };
      return query;
    },
  }),
}));

import { applyLlmCommand, refreshLlmHealthIfDue, getLlmSnapshot, importLlmConnections } from "./llm-admin-store";

function setupTestConnection(overrides: Record<string, unknown> = {}) {
  Object.assign(mocks.connection, {
    id: "connection-1", runtime_ref: "runtime-1", desired_version: 1, applied_version: 1,
    enabled: false, health: "working", account_scope: "account", ...overrides,
  });
  Object.assign(mocks.model, { id: "model-1", connection_id: "connection-1", model_key: "model-1" });
}

beforeEach(() => {
  mocks.rpc.mockReset().mockImplementation((name: string) =>
    Promise.resolve({ data: name === "om_claim_llm_test_lease" ? "lease-1" : true, error: null }),
  );
  mocks.gateway.mockReset().mockRejectedValue(new Error("gateway unavailable"));
  mocks.writes.length = 0;
  Object.keys(mocks.connection).forEach((key) => delete mocks.connection[key]);
  Object.keys(mocks.model).forEach((key) => delete mocks.model[key]);
  setupTestConnection();
});

it("does not erase confirmed billing or authentication blocks during a routine health refresh failure", async () => {
  await expect(refreshLlmHealthIfDue()).resolves.toEqual({ checked: false, error: "gateway_unavailable" });
  expect(mocks.writes).toContainEqual(expect.objectContaining({
    table: "llm_connections", value: { health: "unreachable", error_code: "gateway_unavailable" },
    not: ["health", "in", "(authentication_failed,insufficient_balance)"],
  }));
});

it("records an applied-revision billing failure and blocks the disabled account", async () => {
  mocks.gateway.mockResolvedValue({ valid: false, capabilities: [], errorCode: "insufficient_balance", inputTokens: 4, outputTokens: 2, metadata: "private" });
  await expect(applyLlmCommand("actor-1", { action: "test", connectionId: "connection-1", modelId: "model-1", expectedVersion: 1 })).rejects.toThrow();
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_connections", value: expect.objectContaining({ health: "insufficient_balance", error_code: "insufficient_balance" }), filters: expect.arrayContaining([["applied_version", 1], ["runtime_ref", "runtime-1"]]) }));
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_request_activity", value: expect.objectContaining({ outcome: "insufficient_balance", input_tokens: 4, output_tokens: 2 }) }));
  expect(JSON.stringify(mocks.writes)).not.toContain("private");
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_execution_leases", value: "delete", filters: [["id", "lease-1"]] }));
});

it("records a replacement billing failure without changing the healthy applied credential", async () => {
  setupTestConnection({ desired_version: 2, applied_version: 1, health: "working" });
  mocks.gateway.mockResolvedValue({ valid: false, capabilities: [], errorCode: "insufficient_balance" });
  await expect(applyLlmCommand("actor-1", { action: "test", connectionId: "connection-1", modelId: "model-1", expectedVersion: 2 })).rejects.toThrow();
  expect(mocks.writes.filter((write) => write.table === "llm_connections")).not.toContainEqual(expect.objectContaining({ value: expect.objectContaining({ health: "insufficient_balance" }) }));
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_model_checks", value: expect.objectContaining({ version: 2, valid: false }) }));
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_request_activity", value: expect.objectContaining({ outcome: "insufficient_balance" }) }));
});

it("treats an unrecognized gateway result code as invalid output and bounds recorded usage", async () => {
  mocks.gateway.mockResolvedValue({ valid: false, capabilities: [], errorCode: "private_provider_detail", inputTokens: 5, outputTokens: 2_147_483_648 });
  await expect(applyLlmCommand("actor-1", { action: "test", connectionId: "connection-1", modelId: "model-1", expectedVersion: 1 })).rejects.toThrow("Model returned invalid test output.");
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_request_activity", value: expect.objectContaining({ outcome: "invalid_output", input_tokens: 5, output_tokens: null }) }));
  expect(mocks.writes.filter((write) => write.table === "llm_connections")).not.toContainEqual(expect.objectContaining({ value: expect.objectContaining({ health: "private_provider_detail" }) }));
});

it("clears a block only after a successful test of the same applied revision", async () => {
  setupTestConnection({ health: "insufficient_balance" });
  mocks.gateway.mockResolvedValue({ valid: true, capabilities: ["text", "json"], inputTokens: 3, outputTokens: 1 });
  await applyLlmCommand("actor-1", { action: "test", connectionId: "connection-1", modelId: "model-1", expectedVersion: 1 });
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_connections", value: expect.objectContaining({ health: "working", error_code: null, credential_ready: true }), filters: expect.arrayContaining([["applied_version", 1], ["runtime_ref", "runtime-1"]]) }));
  expect(mocks.rpc).toHaveBeenCalledWith("om_refresh_llm_job_blocks", undefined);
});

 it("deletes through the transactional guard and never deletes history or runtime credentials", async () => {
  await applyLlmCommand("actor-1", { action: "delete", connectionId: "connection-1", expectedVersion: 1 });
  expect(mocks.rpc).toHaveBeenCalledWith("om_delete_llm_connection", { p_connection: "connection-1", p_version: 1, p_operation: expect.any(String) });
  expect(mocks.gateway).not.toHaveBeenCalled();
  expect(mocks.writes.filter(w => w.value === "delete")).toEqual([]);
 });
 it("rejects operations on a deleted connection before touching the gateway", async () => {
  setupTestConnection({ deleted_at: "2026-09-22T00:00:00Z" });
  await expect(applyLlmCommand("actor-1", { action: "activate", connectionId: "connection-1", expectedVersion: 1 })).rejects.toThrow("Connection not found");
  expect(mocks.rpc).not.toHaveBeenCalled();
 });

it("hides tombstones and their models while keeping discovery from resurrecting them", async () => {
  setupTestConnection({ deleted_at: "2026-09-22T00:00:00Z" });
  const snapshot = await getLlmSnapshot();
  expect(snapshot.connections).toEqual([]);
  expect(snapshot.models).toEqual([]);
  mocks.gateway.mockResolvedValue({ connections: [{ id: "runtime-1", provider: "minimax-portal", modelIds: ["model-1"] }], providers: [] });
  await importLlmConnections("actor-1");
  expect(mocks.writes.filter(w => ["llm_connections", "llm_models"].includes(w.table))).toEqual([]);
});


it("recovers a stale Gateway outage after readiness succeeds without inventing a model success", async () => {
  setupTestConnection({ health: "unreachable", error_code: "gateway_unavailable", last_success_at: "2026-09-22T14:41:11Z" });
  mocks.gateway.mockResolvedValue([{ id: "runtime-1", version: 1, ready: true }]);
  await expect(refreshLlmHealthIfDue()).resolves.toEqual({ checked: true });
  const write = mocks.writes.find(w => w.table === "llm_connections");
  expect(write?.value).toMatchObject({ health: "working", error_code: null, credential_ready: true });
  expect(write?.value).not.toHaveProperty("last_success_at");
  expect(write?.filters).toContainEqual(["health", "unreachable"]);
});
it("restores untested after Gateway recovery when there is no verified success", async () => {
  setupTestConnection({ health: "unreachable", error_code: "gateway_unavailable", last_success_at: null });
  mocks.gateway.mockResolvedValue([{ id: "runtime-1", version: 1, ready: true }]);
  await refreshLlmHealthIfDue();
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_connections", value: expect.objectContaining({ health: "untested", error_code: null }) }));
});
it.each(["authentication_failed", "insufficient_balance"])("preserves %s through routine successful readiness", async (health) => {
  setupTestConnection({ health, error_code: health });
  mocks.gateway.mockResolvedValue([{ id: "runtime-1", version: 1, ready: true }]);
  await refreshLlmHealthIfDue();
  expect(mocks.writes).toContainEqual(expect.objectContaining({ table: "llm_connections", value: expect.objectContaining({ health, error_code: health }) }));
});

it("restores routing immediately after a successful test despite an earlier retry delay", async () => {
  setupTestConnection({ enabled: true, health: "unreachable", error_code: "unreachable", retry_after: new Date(Date.now() + 60_000).toISOString() });
  Object.assign(mocks.model, { enabled: true, verified_at: new Date().toISOString(), verified_version: 1, capabilities: ["text", "json"] });
  mocks.gateway.mockResolvedValue({ valid: true, capabilities: ["text", "json"] });
  await applyLlmCommand("actor-1", { action: "test", connectionId: "connection-1", modelId: "model-1", expectedVersion: 1 });
  const recovery = mocks.writes.find(w => w.table === "llm_connections" && (w.value as Record<string, unknown>)?.health === "working");
  const snapshot = {
    connections: [{ ...mocks.connection, ...(recovery?.value as Record<string, unknown>) }],
    models: [mocks.model], routes: [{ workflow: "manage_memory", model_ids: ["model-1"], version: 1 }],
  } as unknown as LlmSnapshot;
  expect(planLlmCandidates(snapshot, "manage_memory")).toHaveLength(1);
});