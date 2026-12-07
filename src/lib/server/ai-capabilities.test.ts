import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAiCapabilities, requireAiAccess, canRunAiJob, AiAccessError, aiJobAdmission, requireAiJobAdmission, AI_RUNTIME_SETUP_REQUIRED } from "./ai-capabilities";
import { selectAgentRuntime } from "../agent-runtime";

const mocks = vi.hoisted(() => ({ entitlement: vi.fn(), workspace: vi.fn(), binding: vi.fn(), trial: vi.fn() }));
vi.mock("./new-account-trial", async original => ({ ...(await original<typeof import("./new-account-trial")>()), getTrialUsage: mocks.trial }));
vi.mock("./email-matching-entitlements", () => ({ getEmailMatchingEntitlement: mocks.entitlement }));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: mocks.workspace }));
vi.mock("./openclaw-bindings", () => ({ ensureOpenClawUserBinding: mocks.binding }));

describe("AI capability boundary", () => {
  beforeEach(() => {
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
    expect(await getAiCapabilities("new")).toMatchObject({ permitted: true, available: true, reason: "available" });
    mocks.trial.mockResolvedValue({ tokenCap: 100, tokensUsed: 100, endsAt: "2099-01-01T00:00:00Z" });
    expect(await getAiCapabilities("new")).toMatchObject({ permitted: false, available: false, reason: "trial_limit_reached" });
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
    expect(await getAiCapabilities("free")).toMatchObject({ permitted: false, runtimeAvailable: true, available: false, reason: "upgrade_required" });
    await expect(requireAiAccess("free")).rejects.toMatchObject({ status: 403, code: "AI_UPGRADE_REQUIRED" });
  });
  it("preserves paid/alpha access while reporting a missing runtime", async () => {
    vi.stubEnv("OPENCLAW_GATEWAY_URL", "");
    expect(await getAiCapabilities("alpha")).toMatchObject({ plan: { tier: "pro" }, permitted: true, runtimeAvailable: false, reason: "runtime_unavailable" });
    await expect(requireAiAccess("alpha")).rejects.toMatchObject({ status: 503, code: "AI_RUNTIME_UNAVAILABLE" });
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
 expect(await getAiCapabilities("owner")).toMatchObject({available:true,runtimeAvailable:true});
 vi.unstubAllEnvs();
});
it("resolves native invocation without provisioning an OpenClaw binding",async()=>{
 vi.stubEnv("ALBARQUE_AGENT_RUNTIME","native");vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS","configured");
 mocks.entitlement.mockResolvedValue({status:"active",smartMatchingEnabled:true});mocks.workspace.mockResolvedValue({});mocks.binding.mockClear();
 const {resolveAgentInvocation}=await import("./agent-invocation");const invocation=await resolveAgentInvocation("owner");
 expect(invocation.runtime.id).toBe("native");expect(invocation.binding).toBeNull();expect(mocks.binding).not.toHaveBeenCalled();
 vi.unstubAllEnvs();
});
