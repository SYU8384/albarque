vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";

const getEmailLabelMock = vi.hoisted(() => vi.fn());
const entitlementMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyJobsMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyCompileJobsMock = vi.hoisted(() => vi.fn());

vi.mock("./email-triage-types", () => {
  class EmailLabelConflictError extends Error {}
  return { EmailLabelConflictError };
});
vi.mock("./email-triage-label-store", () => ({
  getEmailLabel: getEmailLabelMock,
  updateEmailLabel: vi.fn()
}));
vi.mock("./email-triage-label-policy", () => ({
  processEmailLabelPolicyCompileJobs: processEmailLabelPolicyCompileJobsMock,
  processEmailLabelPolicyJobs: processEmailLabelPolicyJobsMock
}));
vi.mock("./email-matching-entitlements", () => ({ getEmailMatchingEntitlement: entitlementMock }));
vi.mock("./supabase-admin", () => {
  const empty = (): Promise<{ data: unknown[]; error: null }> => Promise.resolve({ data: [], error: null });
  const chain: Record<string, unknown> = { then: (r: (v: unknown) => unknown) => empty().then(r) };
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.lt = () => chain;
  chain.limit = () => chain;
  chain.in = () => chain;
  chain.update = () => chain;
  return { createSupabaseAdmin: () => ({ from: () => chain }) };
});

import {
  activateCategoryInterpretation,
  advanceCategoryInterpretation,
  advancePendingCategoryInterpretations,
  archiveCategoryInterpretation,
  cancelCategoryInterpretation,
  discardCategoryDraft,
  failStaleCategoryInterpretations,
  normalizeCategoryInterpretationState,
  startDirectCategoryInterpretation,
  startOrReplaceCategoryInterpretation,
  suggestDirectCategoryPolicies
} from "./email-category-interpretation-lifecycle";

const activeLabel = {
  id: "label-1",
  kind: "custom",
  status: "active",
  activePolicyVersionId: "active-1",
  pendingPolicyVersionId: "newer-pending"
};

function versionRow(status: "compiling" | "active" = "compiling") {
  return {
    id: "pending-1",
    label_id: "label-1",
    definition: "Mail from example.edu",
    counterexamples: "Alumni mail",
    definition_hash: "hash",
    compiler_version: 2,
    compiled_policy: null,
    status,
    preview_status: status === "active" ? "succeeded" : "pending",
    preview_total: 0,
    preview_completed: 0,
    preview_matched: 0
  };
}

function readDb(rpc: ReturnType<typeof vi.fn>, row = versionRow("active")) {
  const versionQuery: Record<string, unknown> = {};
  versionQuery.select = vi.fn(() => versionQuery);
  versionQuery.eq = vi.fn(() => versionQuery);
  versionQuery.single = vi.fn(async () => ({ data: row, error: null }));
  const jobsQuery: Record<string, unknown> = {};
  jobsQuery.select = vi.fn(() => jobsQuery);
  jobsQuery.eq = vi.fn(() => jobsQuery);
  jobsQuery.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
  return {
    rpc,
    from: vi.fn((table: string) => table === "email_label_policy_versions" ? versionQuery : jobsQuery)
  };
}

describe("category interpretation lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entitlementMock.mockResolvedValue({ smartMatchingEnabled: true, status: "active" });
    getEmailLabelMock.mockResolvedValue(activeLabel);
  });

  it("keeps replacement work distinct from the confirmed active policy", () => {
    expect(normalizeCategoryInterpretationState({ id: "pending", labelId: "label", definition: "new", counterexamples: "", definitionHash: "x", compilerVersion: 2, status: "compiling", previewStatus: "pending", previewTotal: 0, previewCompleted: 0, previewMatched: 0 })).toBe("compiling");
    expect(normalizeCategoryInterpretationState({ id: "active", labelId: "label", definition: "old", counterexamples: "", definitionHash: "x", compilerVersion: 2, status: "active", previewStatus: "succeeded", previewTotal: 0, previewCompleted: 0, previewMatched: 0 })).toBe("activation");
  });

  it("begins with the caller observed pointer and never substitutes the current pointer", async () => {
    const rpc = vi.fn(async () => ({ data: versionRow(), error: null }));
    const result = await startOrReplaceCategoryInterpretation("user-1", "label-1", {
      definition: " Mail from example.edu ",
      counterexamples: " Alumni mail ",
      expectedPendingVersionId: null
    }, { rpc } as never);
    expect(result.id).toBe("pending-1");
    expect(rpc).toHaveBeenCalledWith("om_begin_or_replace_email_label_policy_version", expect.objectContaining({
      p_expected_pending_version_id: null,
      p_definition: "Mail from example.edu",
      p_counterexamples: "Alumni mail"
    }));
  });

  it("keeps GitHub and the repository together when matching the description as written", async () => {
    const rpc = vi.fn(async () => ({ data: versionRow(), error: null }));
    const definition = "all github emails regarding my repo albarqiue";
    await startDirectCategoryInterpretation("user-1", "label-1", {
      definition, expectedPendingVersionId: "failed",
      directPolicy: { kind: "semantic", value: definition }
    }, { rpc } as never);
    expect(rpc).toHaveBeenCalledWith("om_begin_direct_email_label_policy_version", expect.objectContaining({
      p_expected_pending_version_id: "failed",
      p_compiled_policy: expect.objectContaining({
        target: { kind: "category", id: "label-1" }, executionClass: "ai_first",
        clauses: [{ conditions: [], semanticCondition: definition }]
      })
    }));
  });

  it("does not truncate meaning, weaken the description or bypass AI access", async () => {
    const rpc = vi.fn();
    const start = (definition: string, value = definition) => startDirectCategoryInterpretation("user-1", "label-1", {
      definition, directPolicy: { kind: "semantic", value }
    }, { rpc } as never);
    await expect(start("x".repeat(1001))).rejects.toThrow("1,000");
    await expect(start("GitHub for my repository", "GitHub")).rejects.toThrow("complete");
    entitlementMock.mockResolvedValue({ smartMatchingEnabled: false, status: "paused" });
    await expect(start("GitHub for my repository")).rejects.toThrow("paused");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("starts a direct rule with a compiled deterministic policy and no compile job", async () => {
    const rpc = vi.fn(async () => ({ data: versionRow(), error: null }));
    await startDirectCategoryInterpretation("user-1", "label-1", {
      definition: "GitHub mail",
      expectedPendingVersionId: "newer-pending",
      directPolicy: { kind: "authenticated_domain_family", value: " github.com " }
    }, { rpc } as never);

    expect(rpc).toHaveBeenCalledWith("om_begin_direct_email_label_policy_version", expect.objectContaining({
      p_expected_pending_version_id: "newer-pending",
      p_definition: "GitHub mail",
      p_counterexamples: "",
      p_compiled_policy: expect.objectContaining({
        target: { kind: "category", id: "label-1" },
        executionClass: "fast",
        clauses: [{ conditions: [{ type: "authenticated_domain_family", value: "github.com" }], semanticCondition: null }]
      })
    }));
  });

  it("rejects a direct rule when uncompiled counterexamples would otherwise be ignored", async () => {
    const rpc = vi.fn();
    await expect(startDirectCategoryInterpretation("user-1", "label-1", {
      definition: "GitHub mail",
      counterexamples: "Except security alerts",
      expectedPendingVersionId: "newer-pending",
      directPolicy: { kind: "authenticated_domain_family", value: "github.com" }
    }, { rpc } as never)).rejects.toMatchObject({ message: expect.stringMatching(/counterexamples/i) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("proposes a verified Vercel domain from matching stored Inbox evidence only", async () => {
    getEmailLabelMock.mockResolvedValue({ ...activeLabel, name: "Vercel" });
    const rows = [
      { sender: "Vercel <notifications@vercel.com>", normalized_from_email: "notifications@vercel.com", return_path: "bounce@vercel.com", dkim_domain: "vercel.com", spf_result: "pass", dmarc_result: "pass", received_at: "2026-08-11T10:00:00.000Z", triage_disposition: "inbox", direction: "incoming" },
      { sender: "Vercel <alerts@vercel.com>", normalized_from_email: "alerts@vercel.com", return_path: "bounce@vercel.com", dkim_domain: "vercel.com", spf_result: "pass", dmarc_result: "pass", received_at: "2026-08-10T10:00:00.000Z", triage_disposition: "inbox", direction: "incoming" },
      { sender: "Agency <updates@agency.example>", normalized_from_email: "updates@agency.example", return_path: "updates@agency.example", dkim_domain: "agency.example", spf_result: "pass", dmarc_result: "pass", subject: "Vercel discussion", received_at: "2026-08-11T11:00:00.000Z", triage_disposition: "inbox", direction: "incoming" },
      { sender: "Vercel <trash@vercel.com>", normalized_from_email: "trash@vercel.com", return_path: "trash@vercel.com", dkim_domain: "vercel.com", spf_result: "pass", dmarc_result: "pass", received_at: "2026-08-11T12:00:00.000Z", triage_disposition: "trash", direction: "incoming" },
      { sender: "Me <me@example.com>", normalized_from_email: "me@example.com", return_path: "me@example.com", dkim_domain: "example.com", spf_result: "pass", dmarc_result: "pass", subject: "Vercel update", received_at: "2026-08-11T12:00:00.000Z", triage_disposition: "inbox", direction: "outgoing" }
    ];
    const query: Record<string, unknown> = {};
    query.select = vi.fn(() => query);
    query.eq = vi.fn(() => query);
    query.neq = vi.fn(() => query);
    query.or = vi.fn(() => query);
    query.order = vi.fn(() => query);
    query.limit = vi.fn(() => query);
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve);
    const result = await suggestDirectCategoryPolicies("user-1", "label-1", { definition: "All emails from Vercel" }, {
      from: vi.fn(() => query)
    } as never);

    expect(result).toEqual([{
      kind: "authenticated_domain_family",
      value: "vercel.com",
      matchCount: 2,
      senderExamples: ["alerts@vercel.com", "notifications@vercel.com"]
    }]);
    expect(query.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(query.eq).toHaveBeenCalledWith("direction", "incoming");
    expect(query.neq).toHaveBeenCalledWith("triage_disposition", "system_hidden");
    expect(query.neq).toHaveBeenCalledWith("triage_disposition", "trash");
  });

  it("returns no direct proposal when Inbox matches do not authenticate a source tied to the category", async () => {
    getEmailLabelMock.mockResolvedValue({ ...activeLabel, name: "Vercel" });
    const query: Record<string, unknown> = {};
    query.select = vi.fn(() => query);
    query.eq = vi.fn(() => query);
    query.neq = vi.fn(() => query);
    query.or = vi.fn(() => query);
    query.order = vi.fn(() => query);
    query.limit = vi.fn(() => query);
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [{
      sender: "Agency <updates@agency.example>", normalized_from_email: "updates@agency.example", return_path: "updates@agency.example", dkim_domain: "agency.example", spf_result: "pass", dmarc_result: "pass", subject: "Vercel discussion", received_at: "2026-08-11T11:00:00.000Z", triage_disposition: "inbox", direction: "incoming"
    }], error: null }).then(resolve);
    await expect(suggestDirectCategoryPolicies("user-1", "label-1", { definition: "All emails from Vercel" }, { from: vi.fn(() => query) } as never)).resolves.toEqual([]);
  });

  it("ranks equal verified-domain candidates by the most recent Inbox evidence", async () => {
    getEmailLabelMock.mockResolvedValue({ ...activeLabel, name: "Vercel" });
    const query: Record<string, unknown> = {};
    query.select = vi.fn(() => query);
    query.eq = vi.fn(() => query);
    query.neq = vi.fn(() => query);
    query.or = vi.fn(() => query);
    query.order = vi.fn(() => query);
    query.limit = vi.fn(() => query);
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [
      { sender: "Alerts <alerts@alerts-vercel.com>", normalized_from_email: "alerts@alerts-vercel.com", return_path: "alerts@alerts-vercel.com", dkim_domain: "alerts-vercel.com", spf_result: "pass", dmarc_result: "pass", received_at: "2026-08-10T10:00:00.000Z", triage_disposition: "inbox", direction: "incoming" },
      { sender: "Vercel <notifications@vercel.com>", normalized_from_email: "notifications@vercel.com", return_path: "notifications@vercel.com", dkim_domain: "vercel.com", spf_result: "pass", dmarc_result: "pass", received_at: "2026-08-11T10:00:00.000Z", triage_disposition: "inbox", direction: "incoming" }
    ], error: null }).then(resolve);

    await expect(suggestDirectCategoryPolicies("user-1", "label-1", { definition: "All emails from Vercel" }, {
      from: vi.fn(() => query)
    } as never)).resolves.toMatchObject([
      { value: "vercel.com", matchCount: 1 },
      { value: "alerts-vercel.com", matchCount: 1 }
    ]);
  });

  it("surfaces over-long instructions as an actionable conflict instead of a generic error", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "Matching instructions are too long" } }));
    await expect(startOrReplaceCategoryInterpretation("user-1", "label-1", {
      definition: "short",
      expectedPendingVersionId: null
    }, { rpc } as never)).rejects.toMatchObject({ message: expect.stringMatching(/too long/) });
  });

  it("surfaces a stale replacement as a conflict", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "Policy version is stale" } }));
    await expect(startOrReplaceCategoryInterpretation("user-1", "label-1", {
      definition: "Updated",
      expectedPendingVersionId: "pending-old"
    }, { rpc } as never)).rejects.toMatchObject({ message: "Policy version is stale" });
  });

  it("surfaces over-long instructions caught by the client-side guard as an actionable conflict", async () => {
    const rpc = vi.fn();
    await expect(startOrReplaceCategoryInterpretation("user-1", "label-1", {
      definition: "x".repeat(2001),
      expectedPendingVersionId: null
    }, { rpc } as never)).rejects.toMatchObject({ message: expect.stringMatching(/characters or fewer/) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("surfaces over-long counterexamples caught by the client-side guard as an actionable conflict", async () => {
    const rpc = vi.fn();
    await expect(startOrReplaceCategoryInterpretation("user-1", "label-1", {
      definition: "short",
      counterexamples: "x".repeat(2001),
      expectedPendingVersionId: null
    }, { rpc } as never)).rejects.toMatchObject({ message: expect.stringMatching(/characters or fewer/) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cancels only the requested pending version and returns the refreshed category", async () => {
    const refreshed = { ...activeLabel, pendingPolicyVersionId: undefined };
    getEmailLabelMock.mockResolvedValueOnce(refreshed);
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const result = await cancelCategoryInterpretation("user-1", "label-1", "pending-1", { rpc } as never);
    expect(rpc).toHaveBeenCalledWith("om_cancel_email_label_policy_version", {
      p_user_id: "user-1", p_label_id: "label-1", p_policy_version_id: "pending-1"
    });
    expect(result.pendingPolicyVersionId).toBeUndefined();
    expect(result.activePolicyVersionId).toBe("active-1");
  });

  it("activates atomically and returns both the confirmed version and refreshed category", async () => {
    const refreshed = { ...activeLabel, activePolicyVersionId: "pending-1", pendingPolicyVersionId: undefined };
    getEmailLabelMock.mockResolvedValue(refreshed);
    const rpc = vi.fn(async () => ({ data: versionRow("active"), error: null }));
    const result = await activateCategoryInterpretation("user-1", "label-1", "pending-1", readDb(rpc) as never);
    expect(rpc).toHaveBeenCalledWith("om_activate_email_label_policy_version", {
      p_user_id: "user-1", p_label_id: "label-1", p_policy_version_id: "pending-1"
    });
    expect(result).toMatchObject({
      version: { id: "pending-1", status: "active" },
      label: { activePolicyVersionId: "pending-1", pendingPolicyVersionId: undefined }
    });
  });

  it("archives through the atomic lifecycle while preserving the confirmed pointer", async () => {
    const archived = { ...activeLabel, status: "archived", pendingPolicyVersionId: undefined };
    getEmailLabelMock.mockResolvedValueOnce(activeLabel).mockResolvedValueOnce(archived);
    const rpc = vi.fn(async () => ({ data: { id: "label-1" }, error: null }));
    const result = await archiveCategoryInterpretation("user-1", "label-1", { rpc } as never);
    expect(rpc).toHaveBeenCalledWith("om_archive_email_label_with_rules", {
      p_user_id: "user-1", p_label_id: "label-1"
    });
    expect(result).toMatchObject({ status: "archived", activePolicyVersionId: "active-1", pendingPolicyVersionId: undefined });
  });

  it("permanently discards only a proposed or archived draft", async () => {
    getEmailLabelMock.mockResolvedValue({ ...activeLabel, status: "proposed" });
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    await discardCategoryDraft("user-1", "label-1", { rpc } as never);
    expect(rpc).toHaveBeenCalledWith("om_discard_email_label_draft", {
      p_user_id: "user-1", p_label_id: "label-1"
    });
  });

  function watchdogDb(staleVersionIds: string[], openJobVersionIds: string[]) {
    const updates: unknown[] = [];
    const doomedFilter: unknown[] = [];
    const thenable = <T extends Record<string, unknown>>(target: T, result: unknown) => {
      (target as Record<string, unknown>).then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
      return target;
    };
    const versionSelect: Record<string, unknown> = {};
    versionSelect.select = vi.fn(() => versionSelect);
    versionSelect.eq = vi.fn(() => versionSelect);
    versionSelect.lt = vi.fn(() => versionSelect);
    versionSelect.limit = vi.fn(() => versionSelect);
    thenable(versionSelect, { data: staleVersionIds.map((id) => ({ id, user_id: "user-1" })), error: null });
    const versionUpdate: Record<string, unknown> = {};
    versionUpdate.update = vi.fn((payload: unknown) => { updates.push(payload); return versionUpdate; });
    versionUpdate.in = vi.fn((_column: string, ids: unknown) => { doomedFilter.push(ids); return versionUpdate; });
    versionUpdate.eq = vi.fn(() => versionUpdate);
    thenable(versionUpdate, { error: null });
    const jobSelect: Record<string, unknown> = {};
    jobSelect.select = vi.fn(() => jobSelect);
    jobSelect.in = vi.fn(() => jobSelect);
    thenable(jobSelect, { data: openJobVersionIds.map((id) => ({ policy_version_id: id })), error: null });
    return {
      updates,
      doomedFilter,
      from: vi.fn((table: string) => {
        if (table === "email_label_policy_compile_jobs") return jobSelect;
        return {
          select: () => versionSelect,
          update: versionUpdate.update
        };
      })
    };
  }

  it("fails stale compiling versions only when no open compile job remains", async () => {
    const db = watchdogDb(["version-stale", "version-open"], ["version-open"]);
    const result = await failStaleCategoryInterpretations(db as never);
    expect(result).toEqual({ failed: 1 });
    expect(db.doomedFilter).toEqual([["version-stale"]]);
    expect(db.updates[0]).toMatchObject({ status: "failed", preview_status: "failed", failure_code: "runtime_failure" });
  });

  it("leaves compiling versions alone while a compile job is still open", async () => {
    const db = watchdogDb(["version-open"], ["version-open"]);
    const result = await failStaleCategoryInterpretations(db as never);
    expect(result).toEqual({ failed: 0 });
    expect(db.updates).toHaveLength(0);
  });

  it("drains preview jobs for the labelled version with bounded concurrency", async () => {
    processEmailLabelPolicyJobsMock
      .mockReset()
      .mockResolvedValueOnce(Array.from({ length: 20 }, (_, index) => ({ jobId: `job-${index}`, ok: true })))
      .mockResolvedValueOnce(Array.from({ length: 20 }, (_, index) => ({ jobId: `job-${index + 20}`, ok: true })))
      .mockResolvedValueOnce(Array.from({ length: 5 }, (_, index) => ({ jobId: `job-${index + 40}`, ok: true })));

    await advanceCategoryInterpretation("label-1", "version-1");

    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledTimes(3);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenNthCalledWith(1, 20, undefined, {
      labelId: "label-1",
      policyVersionId: "version-1",
      concurrency: 5
    });
    expect(processEmailLabelPolicyJobsMock).toHaveBeenNthCalledWith(2, 20, undefined, {
      labelId: "label-1",
      policyVersionId: "version-1",
      concurrency: 5
    });
    expect(processEmailLabelPolicyJobsMock).toHaveBeenNthCalledWith(3, 20, undefined, {
      labelId: "label-1",
      policyVersionId: "version-1",
      concurrency: 5
    });
  });

  it("stops draining once a batch comes back smaller than the batch size", async () => {
    processEmailLabelPolicyJobsMock
      .mockReset()
      .mockResolvedValueOnce(Array.from({ length: 20 }, (_, index) => ({ jobId: `job-${index}`, ok: true })))
      .mockResolvedValueOnce(Array.from({ length: 3 }, (_, index) => ({ jobId: `job-${index + 20}`, ok: true })));

    await advanceCategoryInterpretation("label-1", "version-1");

    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledTimes(2);
  });

  it("passes concurrency 5 to the worker entry point so the 5-min cadence drains at 5x", async () => {
    processEmailLabelPolicyCompileJobsMock.mockReset().mockResolvedValue([]);
    processEmailLabelPolicyJobsMock.mockReset().mockResolvedValue([]);
    await advancePendingCategoryInterpretations(20);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(20, undefined, expect.objectContaining({ concurrency: 5 }));
  });
});
