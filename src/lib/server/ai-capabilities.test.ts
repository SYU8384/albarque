import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmConnection, LlmModel, LlmSnapshot } from "@/lib/llm-admin";
import { getAiCapabilities, requireAiAccess, canRunAiJob, AiAccessError, aiJobAdmission, requireAiJobAdmission, AI_RUNTIME_SETUP_REQUIRED, connectionReadiness } from "./ai-capabilities";
import { selectAgentRuntime } from "../agent-runtime";

const NOW = Date.parse("2026-12-08T09:00:00.000Z");
const stamp = new Date(NOW - 60_000).toISOString();
/** One connection and model, on every route, as the stored snapshot gives them. */
function snapshot(connection: Partial<LlmConnection> = {}, model: Partial<LlmModel> = {}, extra: Array<{ connection: Partial<LlmConnection>; model?: Partial<LlmModel> }> = []): LlmSnapshot {
  const entries = [{ connection, model }, ...extra].map(({ connection, model = {} }, index) => ({
    connection: { id: `c-${index}`, name: "Main", provider: "openai", account_scope: "shared", enabled: true, runtime_ref: "main", desired_version: 1, applied_version: 1,
      health: "working", checked_at: stamp, last_success_at: stamp, error_code: null, max_concurrency: 1, ...connection } as LlmConnection,
    model: { id: `m-${index}`, connection_id: `c-${index}`, model_key: "gpt-6-luna", name: "Luna", capabilities: ["json", "tools"], verified_at: stamp, verified_version: 1, enabled: true, ...model } as LlmModel,
  }));
  const ids = entries.map(entry => entry.model.id);
  return { connections: entries.map(e => e.connection), models: entries.map(e => e.model),
    routes: ["chat", "product_feedback_analysis"].map(workflow => ({ workflow, model_ids: ids, version: 1 })), activity: [], operations: [], blockedJobs: 0 } as unknown as LlmSnapshot;
}
const broker = { ALBARQUE_RUNTIME_URL: "https://broker.test", ALBARQUE_RUNTIME_TOKEN: "token" };
const later = new Date(NOW + 60_000).toISOString();

const mocks = vi.hoisted(() => ({ entitlement: vi.fn(), workspace: vi.fn(), binding: vi.fn(), trial: vi.fn(), snapshot: vi.fn() }));
vi.mock("./llm-admin-store", () => ({ getLlmSnapshot: mocks.snapshot }));
vi.mock("./new-account-trial", async original => ({ ...(await original<typeof import("./new-account-trial")>()), getTrialUsage: mocks.trial }));
vi.mock("./email-matching-entitlements", () => ({ getEmailMatchingEntitlement: mocks.entitlement }));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: mocks.workspace }));
vi.mock("./openclaw-bindings", () => ({ ensureOpenClawUserBinding: mocks.binding }));

describe("connection readiness", () => {
  it.each([
    ["no broker, configuration or saved provider", {}, snapshot(), undefined, "not_connected"],
    ["a route with no model on it", broker, { ...snapshot(), routes: [] } as LlmSnapshot, undefined, "not_connected"],
    ["a working connection through the broker", broker, snapshot(), undefined, "ready"],
    ["a connection last checked long ago", broker, snapshot({ checked_at: new Date(NOW - 3_600_000).toISOString() }), undefined, "ready"],
    ["a rejected key", broker, snapshot({ health: "authentication_failed" }), undefined, "key_rejected"],
    ["an account with no balance", broker, snapshot({ health: "insufficient_balance" }), undefined, "key_rejected"],
    ["a provider asking to wait", broker, snapshot({ health: "rate_limited", retry_after: later }), undefined, "cooling_down"],
    ["one rejected and one waiting", broker, snapshot({ health: "authentication_failed" }, {}, [{ connection: { health: "rate_limited", retry_after: later } }]), undefined, "cooling_down"],
    ["one rejected and one working", broker, snapshot({ health: "authentication_failed" }, {}, [{ connection: {} }]), undefined, "ready"],
    ["a disabled connection", broker, snapshot({ enabled: false }), undefined, "not_connected"],
    ["a model verified for older settings", broker, snapshot({ applied_version: 2 }), undefined, "not_connected"],
    ["a model other than Luna on the hosted service", broker, snapshot({ provider: "anthropic" }, { model_key: "claude-opus-5-5" }), undefined, "not_connected"],
    ["a model without tools, for chat", broker, snapshot({}, { capabilities: ["json"] }), "chat", "not_connected"],
    ["a model without tools, for feedback analysis", broker, snapshot({}, { capabilities: ["json"] }), "product_feedback_analysis", "ready"],
    ["a connection in the server's configuration", { ALBARQUE_DIRECT_CONNECTIONS: JSON.stringify({ main: { baseUrl: "https://provider.test/v1", apiKey: "k" } }) }, snapshot(), undefined, "ready"],
    ["a broken entry in the server's configuration", { ALBARQUE_DIRECT_CONNECTIONS: JSON.stringify({ main: { baseUrl: "http://provider.test/v1", apiKey: "k" } }) }, snapshot(), undefined, "not_connected"],
    ["the provider saved in the desktop app", { ALBARQUE_DESKTOP: "1" }, snapshot({ runtime_ref: "local-ai", provider: "anthropic", credential_ready: true }, { model_key: "claude-opus-5-5" }), undefined, "ready"],
    ["a desktop provider whose key is gone", { ALBARQUE_DESKTOP: "1" }, snapshot({ runtime_ref: "local-ai", credential_ready: false }), undefined, "not_connected"],
    ["the OpenClaw runtime without its gateway", { ...broker, ALBARQUE_AGENT_RUNTIME: "openclaw" }, snapshot(), undefined, "not_connected"],
    ["the OpenClaw runtime with its gateway", { ALBARQUE_AGENT_RUNTIME: "openclaw", OPENCLAW_GATEWAY_URL: "https://gateway.test" }, snapshot(), undefined, "ready"],
  ] as const)("%s: %s", (_state, env, stored, workflow, reason) => {
    expect(connectionReadiness(stored, { env, workflow, now: NOW })).toBe(reason);
  });
});

describe("AI capability boundary", () => {
  beforeEach(() => {
    mocks.snapshot.mockReset().mockResolvedValue(snapshot());
    vi.stubEnv("ALBARQUE_AGENT_RUNTIME","openclaw");
    vi.stubEnv("OPENCLAW_GATEWAY_URL", "https://gateway.invalid");
    mocks.entitlement.mockResolvedValue({ status: "active", smartMatchingEnabled: true });
    mocks.workspace.mockClear(); mocks.binding.mockClear();
    mocks.trial.mockReset(); mocks.trial.mockResolvedValue(null);
  });
  it("stops a new-account trial at its token cap, and only a trial", async () => {
    const trial = { status: "trial", smartMatchingEnabled: true, source: "temporary_trial", trialEndsAt: "2099-01-01T00:00:00Z" };
    mocks.entitlement.mockResolvedValue(trial);
    mocks.trial.mockResolvedValue({ tokenCap: 100, tokensUsed: 40, endsAt: "2099-01-01T00:00:00Z" });
    expect(await getAiCapabilities("new")).toMatchObject({ permitted: true, available: true, reason: "ready" });
    mocks.trial.mockResolvedValue({ tokenCap: 100, tokensUsed: 100, endsAt: "2099-01-01T00:00:00Z" });
    expect(await getAiCapabilities("new")).toMatchObject({ permitted: false, available: false, reason: "not_entitled", entitlement: "trial_limit_reached" });
    await expect(requireAiAccess("new")).rejects.toMatchObject({ status: 403, code: "AI_UPGRADE_REQUIRED" });
    mocks.trial.mockRejectedValue(new Error("usage unavailable"));
    await expect(getAiCapabilities("new")).rejects.toThrow("usage unavailable");
    mocks.trial.mockClear();
    mocks.entitlement.mockResolvedValue({ status: "active", smartMatchingEnabled: true, source: "billing" });
    expect(await getAiCapabilities("paid")).toMatchObject({ permitted: true });
    expect(mocks.trial).not.toHaveBeenCalled();
  });
  afterEach(() => vi.unstubAllEnvs());
  it("keeps free permission separate from runtime configuration", async () => {
    mocks.entitlement.mockResolvedValue({ status: "expired", smartMatchingEnabled: false });
    expect(await getAiCapabilities("free")).toMatchObject({ permitted: false, available: false, reason: "not_entitled", entitlement: "upgrade_required" });
    await expect(requireAiAccess("free")).rejects.toMatchObject({ status: 403, code: "AI_UPGRADE_REQUIRED" });
    // Without AI in the plan, the connections are not read at all.
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
  it("preserves paid/alpha access while reporting a missing runtime", async () => {
    vi.stubEnv("OPENCLAW_GATEWAY_URL", "");
    expect(await getAiCapabilities("alpha")).toMatchObject({ plan: { tier: "pro" }, permitted: true, available: false, reason: "not_connected" });
    await expect(requireAiAccess("alpha")).rejects.toMatchObject({ status: 503, code: "AI_RUNTIME_UNAVAILABLE" });
  });
  it("refuses AI with the provider's reason while its key is rejected or it asks us to wait", async () => {
    mocks.snapshot.mockResolvedValue(snapshot({ health: "authentication_failed" }));
    await expect(requireAiAccess("paid")).rejects.toMatchObject({ status: 503, code: "AI_RUNTIME_UNAVAILABLE", capabilities: { reason: "key_rejected" } });
    expect(await aiJobAdmission("paid", "2026-10-17T00:00:01Z")).toBe("defer");
    mocks.snapshot.mockResolvedValue(snapshot({ health: "rate_limited", retry_after: "2999-01-01T00:00:00Z" }));
    expect(await getAiCapabilities("paid")).toMatchObject({ permitted: true, available: false, reason: "cooling_down" });
  });
  it("answers for one workflow when asked", async () => {
    mocks.snapshot.mockResolvedValue(snapshot({}, { capabilities: ["json"] }));
    expect(await getAiCapabilities("paid", undefined, "chat")).toMatchObject({ reason: "not_connected" });
    expect(await getAiCapabilities("paid", undefined, "product_feedback_analysis")).toMatchObject({ reason: "ready" });
  });
  it.each(["past_due", "expired"])("denies %s even if an enabled flag remains", async status => {
    mocks.entitlement.mockResolvedValue({ status, smartMatchingEnabled: true });
    await expect(requireAiAccess("user")).rejects.toBeInstanceOf(AiAccessError);
  });
  it("does not silently grant access when the entitlement store fails", async () => {
    mocks.entitlement.mockRejectedValue(new Error("store unavailable"));
    await expect(getAiCapabilities("user")).rejects.toThrow("store unavailable");
  });
  it("scopes capability lookups to the caller's server identity", async () => {
    await getAiCapabilities("owner-a");
    expect(mocks.entitlement).toHaveBeenCalledWith("owner-a", undefined);
  });
  it("does not replay jobs created before a downgrade/re-enable transition", async () => {
    mocks.entitlement.mockResolvedValue({ status: "active", smartMatchingEnabled: true, accessStartedAt: "2026-10-17T00:00:00Z" });
    expect(await canRunAiJob("user", "2026-10-16T00:00:00Z")).toBe(false);
    expect(await canRunAiJob("user", "2026-10-17T00:00:01Z")).toBe(true);
    expect(await canRunAiJob("user", undefined)).toBe(false);
  });
  it("defers queued jobs while a permitted account has no runtime, instead of consuming them", async () => {
    vi.stubEnv("OPENCLAW_GATEWAY_URL", "");
    expect(await aiJobAdmission("paid", "2026-10-17T00:00:01Z")).toBe("defer");
    expect(await canRunAiJob("paid", "2026-10-17T00:00:01Z")).toBe(false);
    await expect(requireAiJobAdmission("paid", "2026-10-17T00:00:01Z")).rejects.toThrow(AI_RUNTIME_SETUP_REQUIRED);
    // A job from before the current access period is still consumed, runtime or not.
    mocks.entitlement.mockResolvedValue({ status: "active", smartMatchingEnabled: true, accessStartedAt: "2026-10-17T00:00:00Z" });
    expect(await aiJobAdmission("paid", "2026-10-16T00:00:00Z")).toBe("skip");
    // An account without AI access is skipped, not deferred, even with no runtime.
    mocks.entitlement.mockResolvedValue({ status: "past_due", smartMatchingEnabled: true });
    expect(await aiJobAdmission("lapsed", "2026-10-17T00:00:01Z")).toBe("skip");
    expect(await requireAiJobAdmission("lapsed", "2026-10-17T00:00:01Z")).toBe(false);
  });
  it("runs a permitted job when the runtime is configured", async () => {
    expect(await aiJobAdmission("paid", "2026-10-17T00:00:01Z")).toBe("run");
    expect(await requireAiJobAdmission("paid", "2026-10-17T00:00:01Z")).toBe(true);
  });
  it("blocks direct runtime calls before network access", async () => {
    mocks.entitlement.mockResolvedValue({ status: "expired", smartMatchingEnabled: false });
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(selectAgentRuntime().run({ mode: "chat", userMessage: "hello" } as never, { userId: "free" })).rejects.toMatchObject({ code: "AI_UPGRADE_REQUIRED" });
    expect(fetch).not.toHaveBeenCalled(); fetch.mockRestore();
  });
  it("blocks invocation before provisioning a binding or loading private workspace context", async () => {
    mocks.entitlement.mockResolvedValue({ status: "expired", smartMatchingEnabled: false });
    const { resolveAgentInvocation } = await import("./agent-invocation");
    await expect(resolveAgentInvocation("free")).rejects.toMatchObject({ code: "AI_UPGRADE_REQUIRED" });
    expect(mocks.workspace).not.toHaveBeenCalled(); expect(mocks.binding).not.toHaveBeenCalled();
  });
});

it("does not enqueue AI work for a free account", async () => {
  mocks.entitlement.mockResolvedValue({ status:"expired", smartMatchingEnabled:false });
  const {enqueueEmailWorkJob}=await import("./email-work-job-queue");
  const from=vi.fn();
  expect(await enqueueEmailWorkJob({userId:"free",messageId:"m",kind:"proposal_extraction",dedupeKey:"inbound",extractionVersion:1},{from} as never)).toMatchObject({enqueued:false,skipped:true});
  expect(from).not.toHaveBeenCalled();
});
it("still enqueues AI work for a paid account while the runtime is missing, so it can wait", async () => {
  vi.stubEnv("ALBARQUE_AGENT_RUNTIME","openclaw"); vi.stubEnv("OPENCLAW_GATEWAY_URL","");
  mocks.entitlement.mockResolvedValue({ status:"active", smartMatchingEnabled:true });
  const {enqueueEmailWorkJob}=await import("./email-work-job-queue");
  const insert=vi.fn().mockResolvedValue({ error:null });
  const db={ from:vi.fn(()=>({ insert })) };
  const policy=await import("./email-account-policy");
  const automate=vi.spyOn(policy,"canAutomateEmail").mockResolvedValue(true);
  expect(await enqueueEmailWorkJob({userId:"paid",messageId:"m",kind:"proposal_extraction",dedupeKey:"inbound",extractionVersion:1},db as never)).toMatchObject({enqueued:true});
  expect(insert).toHaveBeenCalledOnce();
  automate.mockRestore(); vi.unstubAllEnvs();
});
it("allows explicitly configured native execution without an OpenClaw gateway",async()=>{
 vi.stubEnv("OPENCLAW_GATEWAY_URL","");vi.stubEnv("ALBARQUE_AGENT_RUNTIME","native");vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS",'{"account":{"baseUrl":"https://provider.test","apiKey":"fixture"}}');
 mocks.entitlement.mockResolvedValue({status:"active",smartMatchingEnabled:true});
 mocks.snapshot.mockResolvedValue(snapshot({runtime_ref:"account"}));
 expect(await getAiCapabilities("owner")).toMatchObject({available:true,reason:"ready"});
 vi.unstubAllEnvs();
});
it("resolves native invocation without provisioning an OpenClaw binding",async()=>{
 vi.stubEnv("ALBARQUE_AGENT_RUNTIME","native");vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS",'{"account":{"baseUrl":"https://provider.test","apiKey":"fixture"}}');mocks.snapshot.mockResolvedValue(snapshot({runtime_ref:"account"}));
 mocks.entitlement.mockResolvedValue({status:"active",smartMatchingEnabled:true});mocks.workspace.mockResolvedValue({});mocks.binding.mockClear();
 const {resolveAgentInvocation}=await import("./agent-invocation");const invocation=await resolveAgentInvocation("owner");
 expect(invocation.runtime.id).toBe("native");expect(invocation.binding).toBeNull();expect(mocks.binding).not.toHaveBeenCalled();
 vi.unstubAllEnvs();
});
