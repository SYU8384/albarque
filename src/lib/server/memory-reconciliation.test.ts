vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalMemoryEntry } from "@/lib/types";
import { memoryContentKey, validateMemoryReconciliationPlan, hasDistinctMemoryPurposes } from "@/lib/memory-reconciliation";
import { duplicateMemoryPlans, buildReconciliationPrompt, reconcileMemoryBatch, processMemoryReconciliationJobs } from "./memory-reconciliation";
const mocks = vi.hoisted(() => ({ run: vi.fn(), snapshot: vi.fn() }));
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: mocks.run }));
vi.mock("./llm-admin-store", () => ({ getLlmSnapshot: mocks.snapshot }));
const e = (id: string, status: "active" | "suggested", bodyMd: string): CanonicalMemoryEntry => ({
  id, status, bodyMd, revision: 1, section: "durable_memory", topicTitle: id, normalizedKey: id,
  confidence: "high", sensitivity: "normal", sourceType: "chat", sourceLabel: "Chat", reason: "",
  createdBy: "agent", firstObservedAt: "2026-10-14", lastObservedAt: "2026-10-14", createdAt: "2026-10-14", updatedAt: "2026-10-14",
});
const pending = e("a", "suggested", "Hollin GSPS doctoral program.");
const active = e("b", "active", "Hollin GSPS doctoral program.");
const plan = { kind: "update", suggestionIds: ["a"], targetIds: ["b"], title: "Program", bodyMd: "Hollin GSPS doctoral program and registration notices.", reason: "Adds notice routing." };
function dbFor(entries: CanonicalMemoryEntry[], claim = false) {
  const rows = entries.map((entry) => ({ id: entry.id, status: entry.status, body_md: entry.bodyMd,
    sensitivity: entry.sensitivity,source_type:entry.sourceType,source_label:entry.sourceLabel,revision: entry.revision, section: entry.section, topic_title: entry.topicTitle, reconciliation: entry.reconciliation }));
  const query: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "order"]) query[name] = vi.fn(() => query);
  query.maybeSingle = vi.fn(async () => ({data:{memory_auto_mode:"suggest_only"},error:null}));
  query.range = vi.fn(async () => ({ data: rows, error: null }));
  const job = { id: "j", user_id: "owner", attempts: 1, lease_token: "token", anchor_cursor: "", candidate_cursor: "" };
  const rpc = vi.fn(async (name: string) => ({ data: name.includes("claim") ? (claim ? [job] : []) : true, error: null }));
  return { db: { from: vi.fn(() => query), rpc } as never, rpc, job, query };
}
describe("memory reconciliation", () => {
  it("continues into notebook organization after the last suggestion is compared", async () => {
    const {db,job}=dbFor([pending]);
    expect(await reconcileMemoryBatch(job,db)).toEqual({anchor:"~notebook",candidate:"",done:false});
  });
  it("automatically applies an explicit correction before creating a conflict review", async () => {
    const quote = "I moved to Tokyo.";
    const incoming = {...e("a","suggested","Lives in Tokyo."),reconciliation:{reason:"First-party correction",targets:[],supersededIds:[],sources:[{verified:true,sourceType:"chat",sourceLabel:"Chat",evidenceQuote:quote,sourceHash:"cd5a680c915449ecacbe3b42a39d5dbd"}]}};
    // Reviewed: MD5 here is a content fingerprint, not a secret.
    // nosemgrep: albarque-weak-hash-for-secret
    incoming.reconciliation.sources[0].sourceHash = createHash("md5").update(quote).digest("hex");
    const saved=e("b","active","Lives in Kyoto.");
    const {db,rpc,job,query}=dbFor([incoming,saved]);
    (query.maybeSingle as ReturnType<typeof vi.fn>).mockResolvedValue({data:{memory_auto_mode:"safe"},error:null});
    mocks.run.mockReset().mockResolvedValueOnce({memoryReconciliation:{kind:"conflict",suggestionIds:["a"],targetIds:["b"],title:"Home",bodyMd:"Lives in Tokyo; previously Kyoto.",reason:"Location changed."}})
      .mockResolvedValueOnce({reply:JSON.stringify({action:"correction",ids:["a","b"],title:"Home",bodyMd:"Lives in Tokyo.",reason:"The user explicitly reported moving."})});
    const staged=await reconcileMemoryBatch(job,db);
    expect(staged.anchor).toBe("~assessment:a");
    expect(rpc).not.toHaveBeenCalled();
    await reconcileMemoryBatch({...job,anchor_cursor:staged.anchor,candidate_cursor:staged.candidate},db);
    expect(rpc).toHaveBeenCalledWith("om_apply_memory_notebook_change",expect.objectContaining({p_kind:"correction",p_ids:["a","b"]}));
    expect(rpc).not.toHaveBeenCalledWith("om_apply_memory_reconciliation",expect.anything());
  });

  beforeEach(() => {
    mocks.run.mockReset();
    const stamp = new Date().toISOString();
    mocks.snapshot.mockResolvedValue({
      connections: [{ id: "connection", enabled: true, provider: "test", applied_version: 1, health: "working", checked_at: stamp, last_success_at: stamp }],
      models: [{ id: "model", connection_id: "connection", enabled: true, verified_at: stamp, verified_version: 1, capabilities: ["json"], model_key: "test" }],
      routes: [{ workflow: "manage_memory", model_ids: ["model"], version: 1 }],
    });
  });
  it("does not consume queue attempts when no compatible model is available", async () => {
    const { db, rpc } = dbFor([pending, active], true);
    mocks.snapshot.mockResolvedValue({ connections: [], models: [], routes: [] });
    const callsBefore = mocks.run.mock.calls.length;
    expect(await processMemoryReconciliationJobs(1, db)).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.run).toHaveBeenCalledTimes(callsBefore);
  });
  it("preserves Unicode and the full content rather than only the first 18 words", () => {
    expect(memoryContentKey("大学院都市科学研究科")).not.toBe(memoryContentKey("大学院経済学研究科"));
    expect(memoryContentKey(" GSPS\n  doctoral ")).toBe(memoryContentKey("gsps doctoral"));
    expect(memoryContentKey("same ".repeat(25) + "urban studies")).not.toBe(memoryContentKey("same ".repeat(25) + "economics"));
  });
  it("deduplicates pending and active entries without combining merely related facts", () => {
    expect(duplicateMemoryPlans([pending, active])[0]).toMatchObject({ kind: "covered", suggestionIds: ["a"], targetIds: ["b"] });
    expect(duplicateMemoryPlans([pending, e("c", "suggested", "TA for Prof Hale at Hollin")])).toEqual([]);
    expect(duplicateMemoryPlans([e("a", "suggested", "大学院都市科学研究科"), e("b", "suggested", "大学院都市科学研究科")])).toHaveLength(1);
  });
  it("rejects unknown, repeated and wrong-status IDs and loss of existing targets", () => {
    expect(validateMemoryReconciliationPlan(plan, [pending, active])).not.toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, targetIds: ["other-owner"] }, [pending, active])).toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, targetIds: ["a"] }, [pending, active])).toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, suggestionIds: ["a", "a"] }, [pending, active])).toBeNull();
    const linked = { ...pending, reconciliation: { kind: "update" as const, targets: [{ id: "c", revision: 1, title: "Program", bodyMd: "Program" }], sources: [], supersededIds: [], reason: "" } };
    expect(validateMemoryReconciliationPlan(plan, [linked, active])).toBeNull();
  });
  it("can suppress full older 2400-character duplicates without truncating the comparison", () => {
    const body = "Long original fact. ".repeat(100);
    const rows = [e("a", "suggested", body), e("b", "active", body)];
    expect(validateMemoryReconciliationPlan(duplicateMemoryPlans(rows)[0], rows)).not.toBeNull();
    expect(duplicateMemoryPlans([rows[0], e("b", "active", body + " Different fact.")])).toEqual([]);
  });
  it("allows explicit pending contradictions but rejects secrets and truncation", () => {
    const other = e("b", "suggested", "Doctoral program is Economics.");
    expect(validateMemoryReconciliationPlan({ ...plan, kind: "conflict", suggestionIds: ["a", "b"], targetIds: [] }, [pending, other])).not.toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, bodyMd: "Password is abc" }, [pending, active])).toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, bodyMd: "x".repeat(1201) }, [pending, active])).toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, reason: "r".repeat(631) }, [pending, active])).not.toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, reason: "r".repeat(1201) }, [pending, active])).toBeNull();
    expect(buildReconciliationPrompt([pending, active], "a")).toContain("Preserve ALL distinct facts");
  });
  it("validates a semantic update and passes revision snapshots to the atomic RPC", async () => {
    const saved = e("b", "active", "Studies urban studies at Hollin.");
    const { db, rpc, job } = dbFor([pending, saved]);
    mocks.run.mockResolvedValue({ reply: "", citations: [], proposedMutations: [], memoryReconciliation: plan });
    const staged=await reconcileMemoryBatch(job, db);
    expect(staged.anchor).toBe("~assessment:a");
    expect(rpc).not.toHaveBeenCalled();
    await reconcileMemoryBatch({...job,anchor_cursor:staged.anchor,candidate_cursor:staged.candidate},db);
    expect(rpc).toHaveBeenCalledWith("om_apply_memory_reconciliation", expect.objectContaining({
      p_user_id: "owner", p_token: "token", p_expected: [{ id: "a", revision: 1, status: "suggested" }, { id: "b", revision: 1, status: "active" }],
    }));
    expect(mocks.run).toHaveBeenLastCalledWith("owner", expect.objectContaining({ mode: "manage_memory", activeSessionId: expect.stringMatching(/^memory-reconciliation:j:/) }), expect.objectContaining({ disableTools: true, timeoutMs: 180000 }));
  });
  it("restarts a deferred assessment after a concurrent saved-memory edit", async () => {
    const saved = e("b", "active", "Studies urban studies at Hollin.");
    const first = dbFor([pending, saved]);
    mocks.run.mockResolvedValue({ memoryReconciliation: plan });
    const staged = await reconcileMemoryBatch(first.job, first.db);
    const changed = dbFor([pending, { ...saved, revision: 2 }]);
    mocks.run.mockClear();
    expect(await reconcileMemoryBatch({ ...changed.job, anchor_cursor: staged.anchor, candidate_cursor: staged.candidate }, changed.db))
      .toEqual({ anchor: "a", candidate: "", done: false });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(changed.rpc).not.toHaveBeenCalled();
  });
  it("does not write when the model finds distinct topics or returns invalid IDs", async () => {
    const { db, rpc, job } = dbFor([pending, e("b", "active", "TA work at Hollin")]);
    mocks.run.mockResolvedValue({ memoryReconciliation: null });
    await reconcileMemoryBatch(job, db);
    expect(rpc).not.toHaveBeenCalledWith("om_apply_memory_reconciliation", expect.anything());
    mocks.run.mockResolvedValue({ memoryReconciliation: { ...plan, targetIds: ["other-owner"] } });
    await expect(reconcileMemoryBatch(job, db)).rejects.toThrow("Invalid memory");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("pauses provider blocks and retains failed suggestions", async () => {
    const { db, rpc } = dbFor([pending, e("b", "active", "TA work")], true);
    mocks.run.mockResolvedValue({ error: "LLM_BLOCKED: insufficient_balance" });
    await processMemoryReconciliationJobs(1, db);
    expect(rpc).toHaveBeenCalledWith("om_finish_memory_reconciliation", expect.objectContaining({ p_pause: true, p_error: "LLM_BLOCKED: insufficient_balance" }));
    expect(rpc.mock.calls.some(([name]) => name === "om_apply_memory_reconciliation")).toBe(false);
  });
  it("retries invalid output with the bounded queue rather than pausing forever", async () => {
    const { db, rpc } = dbFor([pending, e("b", "active", "TA work")], true);
    mocks.run.mockResolvedValue({ error: "LLM_BLOCKED: invalid_output" });
    await processMemoryReconciliationJobs(1, db);
    expect(rpc).toHaveBeenCalledWith("om_finish_memory_reconciliation", expect.objectContaining({ p_pause: false }));
  });
  it("covers all candidates across smaller pages without skipping the anchor", async () => {
    const rows = [pending, ...Array.from({ length: 13 }, (_, index) => e(String.fromCharCode(98 + index), "suggested", `Distinct fact ${index}`))];
    const { db, job } = dbFor(rows);
    mocks.run.mockResolvedValue({ memoryReconciliation: null });
    const first = await reconcileMemoryBatch(job, db);
    expect(first).toEqual({ anchor: "a", candidate: "g", done: false });
    const second = await reconcileMemoryBatch({ ...job, anchor_cursor: first.anchor, candidate_cursor: first.candidate }, db);
    expect(second).toEqual({ anchor: "a", candidate: "m", done: false });
    const third = await reconcileMemoryBatch({ ...job, anchor_cursor: second.anchor, candidate_cursor: second.candidate }, db);
    expect(third).toEqual({ anchor: "a", candidate: "n", done: false });
  });
  it("isolates inference identity when conflict context changes without losing facts", async () => {
    const item = { ...pending, bodyMd: "New registration notices." };
    const first = dbFor([item, active]);
    mocks.run.mockResolvedValue({ memoryReconciliation: null });
    await reconcileMemoryBatch(first.job, first.db);
    const originalKey = mocks.run.mock.lastCall?.[2].idempotencyKey;
    const second = dbFor([{ ...item, reconciliation: { kind: "conflict", targets: [], sources: [], supersededIds: [], reason: "Unresolved claims." } }, active]);
    await reconcileMemoryBatch(second.job, second.db);
    expect(mocks.run.mock.lastCall?.[2].idempotencyKey).not.toBe(originalKey);
    const originalSession = mocks.run.mock.lastCall?.[1].activeSessionId;
    await reconcileMemoryBatch({ ...second.job, attempts: 2 }, second.db);
    expect(mocks.run.mock.lastCall?.[1].activeSessionId).not.toBe(originalSession);
  });
  it("advances an unchanged open conflict without rewriting or clearing it", async () => {
    const existing = { ...e("a", "suggested", "Two sources name GSPS and SPSE; owner must confirm."), topicTitle: "Program unit conflict", reconciliation: { kind: "conflict" as const, targets: [], sources: [], supersededIds: [], reason: "Unresolved." } };
    const unchanged = { kind: "conflict", suggestionIds: ["a"], targetIds: [], title: existing.topicTitle, bodyMd: existing.bodyMd, reason: "Await owner decision." };
    expect(validateMemoryReconciliationPlan(unchanged, [existing, active])).not.toBeNull();
    expect(validateMemoryReconciliationPlan({ ...unchanged, bodyMd: "Choose the newer GSPS claim." }, [existing, active])).toBeNull();
    const { db, rpc, job } = dbFor([existing, active]);
    mocks.run.mockResolvedValue({ memoryReconciliation: unchanged });
    expect(await reconcileMemoryBatch(job, db)).toEqual({ anchor: "a", candidate: "b", done: false });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("retains unresolved conflicts and rejects merge plans with saved targets", () => {
    const conflicted = { ...pending, reconciliation: { kind: "conflict" as const, targets: [{ id: "b", revision: 1, title: "Program", bodyMd: "Program" }], sources: [], supersededIds: [], reason: "Claims conflict." } };
    expect(validateMemoryReconciliationPlan(plan, [conflicted, active])).toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, kind: "conflict" }, [conflicted, active])).not.toBeNull();
    expect(validateMemoryReconciliationPlan({ ...plan, kind: "merge", suggestionIds: ["a", "c"] }, [pending, e("c", "suggested", "Other program fact"), active])).toBeNull();
    expect(buildReconciliationPrompt([conflicted, active], "a")).toContain('merge requires targetIds=[]');
    expect(buildReconciliationPrompt([conflicted, active], "a")).toContain('"reconciliationKind":"conflict"');
  });
  it("vetoes broad university bundles and paper additions to enrollment while allowing real same-purpose overlap", async () => {
    const ta = { ...e("a", "suggested", "TA for Prof Hale; employment paperwork through the office."), topicTitle: "TA work at Hollin" };
    const seminar = { ...e("b", "suggested", "Participates in a joint seminar with Prescott and Kurata."), topicTitle: "Joint seminar participation" };
    const advisor = { ...e("c", "suggested", "Matsuda approved serving as sub-advisor for fall 2026."), topicTitle: "Hollin sub-advisor" };
    const broad = { kind: "merge" as const, suggestionIds: ["a", "b", "c"], targetIds: [], title: "Academic relationships", bodyMd: "All three complete facts.", reason: "Related university." };
    expect(hasDistinctMemoryPurposes(broad, [ta, seminar, advisor])).toBe(true);
    const { db, rpc, job } = dbFor([ta, seminar, advisor]);
    mocks.run.mockResolvedValue({ memoryReconciliation: broad });
    await reconcileMemoryBatch(job, db);
    expect(rpc).not.toHaveBeenCalled();
    const paper = { ...e("a", "suggested", "Currently writing a QCA research paper."), topicTitle: "QCA paper" };
    const enrolled = { ...e("b", "active", "Registered with MyHollin; receives doctoral-program notices."), topicTitle: "Doctoral program enrollment" };
    expect(hasDistinctMemoryPurposes(plan, [paper, enrolled])).toBe(true);
    expect(hasDistinctMemoryPurposes({ ...broad, suggestionIds: ["a", "b"] }, [seminar, { ...seminar, id: "a" }])).toBe(false);
    const lab = { ...e("a", "suggested", "Matsuda Lab uses Seminar House accommodation for research stays."), topicTitle: "Research lab affiliation" };
    expect(hasDistinctMemoryPurposes({ ...broad, suggestionIds: ["a", "b"] }, [lab, seminar])).toBe(true);
    expect(hasDistinctMemoryPurposes({ ...broad, suggestionIds: ["a", "b"] }, [{ ...seminar, id: "a", topicTitle: "Joint seminar participation with Kurata lab" }, seminar])).toBe(false);
  });
});
