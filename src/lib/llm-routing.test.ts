import { describe, expect, it } from "vitest";
import { planLlmCandidates } from "./llm-routing";
import { summarizeLlms, type LlmSnapshot } from "./llm-admin";
const now = Date.parse("2026-09-06T10:00:00Z");
function fixture(): LlmSnapshot {
  return {
    connections: ["one", "two"].map((id) => ({
      id,
      name: id,
      provider: "same-provider",
      account_scope: "account",
      enabled: true,
      runtime_ref: id,
      desired_version: 1,
      applied_version: 1,
      health: "working",
      checked_at: new Date(now).toISOString(),
      last_success_at: new Date(now - 1000).toISOString(),
      error_code: null,
      max_concurrency: 2,
    })),
    models: ["one", "two"].map((id) => ({
      id: `m-${id}`,
      connection_id: id,
      name: id,
      model_key: "model",
      capabilities: ["json"],
      verified_at: new Date(now).toISOString(),
      verified_version: 1,
      enabled: true,
    })),
    routes: [{ workflow: "chat", model_ids: ["m-one", "m-two"], version: 3 }],
    activity: [],
    operations: [],
    blockedJobs: 4,
  };
}
describe("evidence-based LLM routing", () => {
  it("allows an explicit recovery probe of a stale verified configuration after the job backoff", () => {
    const s=fixture();s.connections.forEach(c=>{c.checked_at=new Date(now-900001).toISOString();c.health="unreachable";c.retry_after=new Date(now-60000).toISOString();});
    expect(planLlmCandidates(s,"chat",undefined,["json"],now)).toEqual([]);
    expect(planLlmCandidates(s,"chat",undefined,["json"],now,false,true)).toHaveLength(2);
    s.connections[0].health="authentication_failed";s.connections[1].retry_after=new Date(now+1000).toISOString();
    expect(planLlmCandidates(s,"chat",undefined,["json"],now,false,true)).toEqual([]);
    s.connections[0].health="working";s.models[0].verified_version=2;s.connections[1].retry_after=null;s.connections[1].last_success_at=null;
    expect(planLlmCandidates(s,"chat",undefined,["json"],now,false,true)).toEqual([]);
  });
  it("preserves explicit alternative order and distinct same-provider connections", () => {
    expect(
      planLlmCandidates(fixture(), "chat", undefined, undefined, now).map((c) => c.connection.id),
    ).toEqual(["one", "two"]);
  });
  it("skips confirmed bad credentials while retaining the configured alternative", () => {
    const s = fixture();
    s.connections[0].health = "authentication_failed";
    expect(
      planLlmCandidates(s, "chat", undefined, undefined, now).map((c) => c.connection.id),
    ).toEqual(["two"]);
    expect(summarizeLlms(s, now)).toMatchObject({
      state: "Degraded",
      available: 1,
      enabled: 2,
      blockedJobs: 4,
    });
  });
  it("does not invent an alternative from another workflow", () => {
    const s = fixture();
    s.routes[0].model_ids = ["m-one"];
    s.connections[0].enabled = false;
    expect(planLlmCandidates(s, "chat", undefined, undefined, now)).toEqual([]);
  });
  it("does not infer readiness from credentials alone or stale observations", () => {
    const s = fixture();
    s.connections[0].last_success_at = null;
    s.connections[1].checked_at = new Date(now - 600001).toISOString();
    expect(planLlmCandidates(s, "chat", undefined, undefined, now)).toEqual([]);
    expect(summarizeLlms(s, now).state).toBe("Unknown");
  });
  it("preserves the active revision while a replacement is staged", () => {
    const s = fixture();
    s.connections[0].desired_version = 2;
    expect(
      planLlmCandidates(s, "chat", undefined, undefined, now)[0].connection.applied_version,
    ).toBe(1);
  });
  it("rejects unverified versions and unsupported vision", () => {
    const s = fixture();
    s.models[0].verified_version = 2;
    expect(planLlmCandidates(s, "chat", undefined, undefined, now).map((c) => c.model.id)).toEqual([
      "m-two",
    ]);
    expect(planLlmCandidates(s, "chat", undefined, ["json", "image"], now)).toEqual([]);
  });
  it("honors durable model ownership and rate-limit backoff", () => {
    const s = fixture();
    s.connections[0].retry_after = new Date(now + 10000).toISOString();
    expect(planLlmCandidates(s, "chat", "m-one", undefined, now)).toEqual([]);
    expect(planLlmCandidates(s, "chat", "m-two", undefined, now)).toHaveLength(1);
  });
  it("keeps an owned job on its model after routing changes", () => {
    const s = fixture();
    s.routes[0].model_ids = ["m-two"];
    expect(
      planLlmCandidates(s, "chat", "m-one", undefined, now, true).map((c) => c.model.id),
    ).toEqual(["m-one"]);
    expect(planLlmCandidates(s, "chat", "m-one", undefined, now)).toEqual([]);
  });
});
