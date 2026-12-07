import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  feedbackRows: [] as Array<Record<string, unknown>>,
  analysisRows: [] as Array<Record<string, unknown>>,
  analysisInserts: [] as Array<Record<string, unknown>>,
  eventRows: [] as Array<Record<string, unknown>>,
  messageRows: [] as Array<Record<string, unknown>>,
  propose: vi.fn(),
  createOrganizationRule: vi.fn()
}));

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: mocks.from })
}));

vi.mock("./email-triage-rule-proposals", () => ({
  proposeEmailTriageRule: mocks.propose
}));

vi.mock("./email-triage-rules", () => ({
  createEmailTriageRuleSet: vi.fn()
}));
vi.mock("./organization-triage-rule-store", () => ({
  createOrganizationTriageRuleDraft: mocks.createOrganizationRule
}));

function query(data: Array<Record<string, unknown>>, includeInsert = false) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "gte", "order", "eq", "in"]) {
    builder[method] = vi.fn(() => builder);
  }
  builder.limit = vi.fn(() => Promise.resolve({ data, error: null }));
  if (includeInsert) {
    builder.insert = vi.fn((row: Record<string, unknown>) => {
      mocks.analysisInserts.push(row);
      return Promise.resolve({ error: null });
    });
  }
  return builder;
}

function snapshot(queue: "fyi" | "review" = "fyi") {
  return {
    queue,
    priority: queue === "review" ? "high" : "low",
    disposition: "inbox",
    flags: queue === "review" ? ["security"] : [],
    dueAt: null
  };
}

function feedbackRow(clusterKey: string, userId: string, createdAt: string, after = snapshot()) {
  return {
    user_id: userId,
    cluster_key: clusterKey,
    sender_domain: clusterKey + ".example",
    list_domain: null,
    subject_pattern: "weekly update",
    redacted_reason: "This is editorial mail.",
    before_triage: snapshot("review"),
    after_triage: after,
    created_at: createdAt
  };
}

describe("admin email triage feedback overview", () => {
  beforeEach(() => {
    mocks.feedbackRows = [];
    mocks.analysisRows = [];
    mocks.analysisInserts = [];
    mocks.eventRows = [];
    mocks.messageRows = [];
    mocks.from.mockReset().mockImplementation((table: string) => {
      if (table === "email_triage_feedback") return query(mocks.feedbackRows);
      if (table === "email_triage_feedback_cluster_analyses") return query(mocks.analysisRows, true);
      if (table === "email_triage_events") return query(mocks.eventRows);
      if (table === "email_messages") {
        const builder: Record<string, unknown> = {};
        builder.select = vi.fn(() => builder);
        builder.in = vi.fn(async (_column: string, ids: string[]) => {
          const search = new URLSearchParams({ id: "in.(" + ids.join(",") + ")" });
          if (search.toString().length > 8192) {
            return { data: null, error: { message: "URI too long" } };
          }
          const requested = new Set(ids);
          return { data: mocks.messageRows.filter((message) => requested.has(String(message.id))), error: null };
        });
        return builder;
      }
      return query([]);
    });
    mocks.propose.mockReset().mockResolvedValue({
      target: { kind: "workflow", view: "fyi" },
      groups: [],
      originalIntent: "Keep editorial mail in FYI.",
      summary: "This appears user-specific.",
      warnings: [],
      confidence: 0.7
    });
    mocks.createOrganizationRule.mockReset().mockResolvedValue({ id: "org-rule-1", status: "proposed" });
  });

  it("shows every redacted pattern while gating system analysis at three users", async () => {
    mocks.feedbackRows = [
      feedbackRow("solo", "user-private-1", "2026-07-23T10:00:00.000Z"),
      feedbackRow("shared", "user-private-1", "2026-07-23T09:00:00.000Z"),
      feedbackRow("shared", "user-private-2", "2026-07-23T09:01:00.000Z"),
      feedbackRow("shared", "user-private-3", "2026-07-23T09:02:00.000Z")
    ];

    const { listAdminEmailTriageFeedbackClusters } = await import("./email-triage-feedback");
    const overview = await listAdminEmailTriageFeedbackClusters();

    expect(overview.summary).toEqual({
      feedbackCount: 4,
      patternCount: 2,
      eligiblePatternCount: 1,
      needsAnalysisCount: 1,
      proposalReadyCount: 0
    });
    expect(overview.clusters.map((cluster) => ({
      key: cluster.key,
      eligible: cluster.eligibleForSystemAnalysis,
      status: cluster.analysisStatus
    }))).toEqual([
      { key: "shared", eligible: true, status: "needs_analysis" },
      { key: "solo", eligible: false, status: "below_threshold" }
    ]);
    expect(JSON.stringify(overview)).not.toContain("user-private");
  });

  it("marks unchanged analyzed evidence as current and new feedback as needing analysis", async () => {
    mocks.feedbackRows = [
      feedbackRow("proposal", "u1", "2026-07-20T09:00:00.000Z"),
      feedbackRow("proposal", "u2", "2026-07-20T09:01:00.000Z"),
      feedbackRow("proposal", "u3", "2026-07-20T09:02:00.000Z"),
      feedbackRow("stale", "u1", "2026-07-23T09:00:00.000Z"),
      feedbackRow("stale", "u2", "2026-07-23T09:01:00.000Z"),
      feedbackRow("stale", "u3", "2026-07-23T09:02:00.000Z")
    ];
    mocks.analysisRows = [
      {
        cluster_key: "proposal",
        feedback_count: 3,
        user_count: 3,
        analysis: { summary: "Drafted a bounded global pattern." },
        proposed_organization_rule_id: "rule-1",
        created_at: "2026-07-21T00:00:00.000Z"
      },
      {
        cluster_key: "stale",
        feedback_count: 3,
        user_count: 3,
        analysis: { summary: "Old recommendation." },
        proposed_organization_rule_id: null,
        created_at: "2026-07-22T00:00:00.000Z"
      }
    ];

    const { listAdminEmailTriageFeedbackClusters } = await import("./email-triage-feedback");
    const overview = await listAdminEmailTriageFeedbackClusters();

    expect(overview.clusters.find((cluster) => cluster.key === "proposal")).toMatchObject({
      analysisStatus: "proposal_ready",
      latestAnalysisSummary: "Drafted a bounded global pattern."
    });
    expect(overview.clusters.find((cluster) => cluster.key === "stale")).toMatchObject({
      analysisStatus: "needs_analysis"
    });
  });

  it("blocks focused system analysis below the three-user threshold", async () => {
    mocks.feedbackRows = [feedbackRow("solo", "u1", "2026-07-23T10:00:00.000Z")];

    const { analyzeAdminEmailTriageFeedbackCluster } = await import("./email-triage-feedback");

    await expect(analyzeAdminEmailTriageFeedbackCluster("admin-1", "solo")).rejects.toMatchObject({
      message: "A pattern needs feedback from at least three users before it can be analyzed.",
      status: 409
    });
    expect(mocks.propose).not.toHaveBeenCalled();
  });

  it("bounds redacted analysis prompts and idempotency keys for long clusters", async () => {
    const clusterKey = "cluster-" + "x".repeat(220);
    mocks.feedbackRows = [
      feedbackRow(clusterKey, "u1", "2026-07-23T09:00:00.000Z"),
      feedbackRow(clusterKey, "u2", "2026-07-23T09:01:00.000Z"),
      feedbackRow(clusterKey, "u3", "2026-07-23T09:02:00.000Z")
    ].map((row, index) => ({ ...row, redacted_reason: "reason-" + index + "-" + "y".repeat(500) }));

    const { analyzeAdminEmailTriageFeedbackCluster } = await import("./email-triage-feedback");
    await analyzeAdminEmailTriageFeedbackCluster("admin-1", clusterKey);

    const request = mocks.propose.mock.calls[0]?.[1] as { instruction: string; clientRequestId: string };
    expect(request.instruction.length).toBeLessThanOrEqual(2000);
    expect(request.clientRequestId.length).toBeLessThanOrEqual(160);
  });

  it("caps batch analysis at ten changed eligible patterns and continues after one failure", async () => {
    for (let clusterIndex = 0; clusterIndex < 12; clusterIndex += 1) {
      for (let userIndex = 0; userIndex < 3; userIndex += 1) {
        mocks.feedbackRows.push(feedbackRow("cluster-" + clusterIndex, "u-" + userIndex, "2026-07-23T09:0" + userIndex + ":00.000Z"));
      }
    }
    mocks.propose
      .mockRejectedValueOnce(new Error("runtime unavailable"))
      .mockResolvedValue({
        target: { kind: "workflow", view: "fyi" },
        groups: [],
        originalIntent: "Keep editorial mail in FYI.",
        summary: "Recommendation only.",
        warnings: [],
        confidence: 0.7
      });

    const { analyzeAdminEmailTriageFeedbackBatch } = await import("./email-triage-feedback");
    const result = await analyzeAdminEmailTriageFeedbackBatch("admin-1");

    expect(result.requestedCount).toBe(10);
    expect(result.analyzedCount).toBe(9);
    expect(result.failedCount).toBe(1);
    expect(result.results).toHaveLength(10);
    expect(mocks.propose).toHaveBeenCalledTimes(10);
    expect(mocks.analysisInserts).toHaveLength(9);
    expect(mocks.createOrganizationRule).not.toHaveBeenCalled();
  });

  it("requires both five corrections and three distinct users for observed patterns without creating proposals", async () => {
    mocks.eventRows = [
      ...["u1", "u1", "u2", "u2", "u3"].map((user_id, index) => ({
        user_id, message_id: "shared-" + index,
        after_json: snapshot("review"), created_at: "2026-07-23T09:0" + index + ":00.000Z"
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        user_id: "one-user", message_id: "solo-" + index,
        after_json: snapshot("review"), created_at: "2026-07-23T10:0" + index + ":00.000Z"
      }))
    ];
    mocks.messageRows = [
      ...Array.from({ length: 5 }, (_, index) => ({
        id: "shared-" + index, sender: "notice@example.org", normalized_from_email: "notice@example.org",
        dmarc_result: "pass", dkim_domain: "example.org", subject: "Shared notice"
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        id: "solo-" + index, sender: "notice@solo.org", normalized_from_email: "notice@solo.org",
        dmarc_result: "pass", dkim_domain: "solo.org", subject: "Solo notice"
      }))
    ];
    const { listAdminEmailTriageFeedbackClusters } = await import("./email-triage-feedback");
    const overview = await listAdminEmailTriageFeedbackClusters();
    expect(overview.observedPatterns).toHaveLength(1);
    expect(overview.observedPatterns[0]).toMatchObject({
      eventCount: 5, userCount: 3,
      condition: { matchType: "authenticated_domain", matchValue: "example.org" }
    });
    expect(mocks.createOrganizationRule).not.toHaveBeenCalled();
  });
  it("keeps observed priority changes separate from routing and retains legacy route evidence", async () => {
    const changes = [
      { before: snapshot(), after: { ...snapshot(), priority: "high" } },
      { before: { triage_queue: "fyi", triage_disposition: "inbox", triage_priority: "high" }, after: snapshot() },
      { before: {}, after: snapshot() },
      { before: { ...snapshot(), priority: "invalid" }, after: snapshot() },
      { before: { ...snapshot(), queue: "needs_reply" }, after: { ...snapshot(), queue: "to_do", priority: "high" } },
      { before: snapshot(), after: {} }
    ];
    mocks.eventRows = changes.flatMap(({ before, after }, group) =>
      ["u1", "u2", "u3", "u1", "u2"].map((user_id, index) => ({
        user_id, message_id: group + "-" + index, before_json: before, after_json: after,
        created_at: "2026-07-23T09:00:00.000Z"
      }))
    );
    mocks.messageRows = mocks.eventRows.map(({ message_id }) => ({
      id: message_id, list_id: "newsletter.example.org"
    }));

    const { listAdminEmailTriageFeedbackClusters } = await import("./email-triage-feedback");
    const { observedPatterns } = await listAdminEmailTriageFeedbackClusters();

    expect(observedPatterns.map(({ target, eventCount, userCount }) => ({ target, eventCount, userCount })))
      .toEqual(expect.arrayContaining([
        { target: { kind: "priority", priority: "high" }, eventCount: 5, userCount: 3 },
        { target: { kind: "priority", priority: "low" }, eventCount: 5, userCount: 3 },
        { target: { kind: "workflow", view: "fyi" }, eventCount: 10, userCount: 3 },
        { target: { kind: "workflow", view: "suggestions" }, eventCount: 5, userCount: 3 }
      ]));
    expect(observedPatterns).toHaveLength(4);
    expect(mocks.createOrganizationRule).not.toHaveBeenCalled();
  });

  it("combines observed evidence across URL-sized message batches before applying privacy thresholds", async () => {
    const ids = Array.from({ length: 250 }, (_, index) =>
      "00000000-0000-4000-8000-" + String(index).padStart(12, "0")
    );
    const sharedIndices = new Set([0, 49, 99, 197, 249]);
    mocks.eventRows = ids.map((id, index) => ({
      user_id: "user-" + (index % 3), message_id: id,
      after_json: snapshot("review"), created_at: "2026-07-23T09:00:00.000Z"
    }));
    mocks.messageRows = ids.map((id, index) => ({
      id, list_id: sharedIndices.has(index) ? "newsletter.example.org" : "list-" + index + ".example.org"
    }));

    const { listAdminEmailTriageFeedbackClusters } = await import("./email-triage-feedback");
    const overview = await listAdminEmailTriageFeedbackClusters();

    expect(overview.observedPatterns).toHaveLength(1);
    expect(overview.observedPatterns[0]).toMatchObject({
      eventCount: 5, userCount: 3,
      condition: { matchType: "list_id", matchValue: "newsletter.example.org" }
    });
  });

  it("creates only an inactive organization proposal from eligible reported feedback", async () => {
    mocks.feedbackRows = [
      feedbackRow("shared", "u1", "2026-07-23T09:00:00.000Z"),
      feedbackRow("shared", "u2", "2026-07-23T09:01:00.000Z"),
      feedbackRow("shared", "u3", "2026-07-23T09:02:00.000Z")
    ];
    mocks.propose.mockResolvedValue({
      target: { kind: "workflow", view: "fyi" },
      groups: [{ conditions: [{ matchType: "authenticated_domain", matchValue: "shared.example" }] }],
      originalIntent: "Route authenticated shared.example mail to FYI.",
      summary: "Cross-user organization candidate.",
      warnings: [],
      confidence: 0.9
    });

    const { analyzeAdminEmailTriageFeedbackCluster } = await import("./email-triage-feedback");
    const result = await analyzeAdminEmailTriageFeedbackCluster("admin-1", "shared");

    expect(result.organizationRule).toMatchObject({ id: "org-rule-1", status: "proposed" });
    expect(mocks.createOrganizationRule).toHaveBeenCalledOnce();
    expect(mocks.createOrganizationRule.mock.calls[0]?.[1]).toMatchObject({
      source: "reported_feedback",
      effect: { workflow: "fyi" }
    });
  });

  it("uses agreeing reported priority deltas to draft an inactive effect without a route", async () => {
    mocks.feedbackRows = ["u1", "u2", "u3"].map((user, index) => ({
      ...feedbackRow("shared", user, "2026-07-23T09:0" + index + ":00.000Z"),
      before_triage: snapshot(), after_triage: { ...snapshot(), priority: "high" }
    }));
    mocks.propose.mockResolvedValue({
      groups: [{ conditions: [{ matchType: "authenticated_domain", matchValue: "shared.example" }] }],
      originalIntent: "Raise priority.", summary: "Shared priority preference.", warnings: []
    });
    mocks.createOrganizationRule.mockResolvedValue({ id: "priority-proposal", status: "proposed" });
    const { analyzeAdminEmailTriageFeedbackCluster } = await import("./email-triage-feedback");

    await analyzeAdminEmailTriageFeedbackCluster("admin-1", "shared");

    expect(mocks.propose).toHaveBeenCalledWith("admin-1", expect.objectContaining({
      target: { kind: "priority", priority: "high" }
    }));
    expect(mocks.createOrganizationRule).toHaveBeenCalledWith("admin-1", expect.objectContaining({
      effect: { priority: "high" }, source: "reported_feedback"
    }), expect.anything());
  });

  it("rejects an entire learned organization proposal when any condition is unsupported", async () => {
    mocks.feedbackRows = [
      feedbackRow("shared", "u1", "2026-07-23T09:00:00.000Z"),
      feedbackRow("shared", "u2", "2026-07-23T09:01:00.000Z"),
      feedbackRow("shared", "u3", "2026-07-23T09:02:00.000Z")
    ];
    mocks.propose.mockResolvedValue({
      target: { kind: "workflow", view: "fyi" },
      groups: [{ conditions: [
        { matchType: "authenticated_domain", matchValue: "shared.example" },
        { matchType: "sender_domain", matchValue: "shared.example" }
      ] }],
      originalIntent: "Unsafe mixed proposal.",
      summary: "Must remain a recommendation.",
      warnings: [],
      confidence: 0.9
    });

    const { analyzeAdminEmailTriageFeedbackCluster } = await import("./email-triage-feedback");
    const result = await analyzeAdminEmailTriageFeedbackCluster("admin-1", "shared");

    expect(result.classification).toBe("user_or_category_specific");
    expect(result.organizationRule).toBeUndefined();
    expect(mocks.createOrganizationRule).not.toHaveBeenCalled();
  });


});

describe("personal correction target", () => {
  const base = { queue: "fyi", priority: "low", disposition: "inbox", flags: [], dueAt: null } as const;

  beforeEach(() => {
    mocks.propose.mockReset().mockResolvedValue({ id: "proposal-1" });
    mocks.from.mockReset().mockImplementation((table: string) => {
      if (table === "email_messages") {
        return { select: () => ({ eq: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: "m1", sender: "a@example.com", subject: "Digest", list_id: null, matched_organization_rule_id: null }, error: null }) }) }) }) };
      }
      if (table === "email_triage_feedback") {
        return {
          insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: "f1", message_id: "m1", reason: "x", before_triage: {}, after_triage: {}, proposal_status: "pending" }, error: null }) }) }),
          update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: "f1", message_id: "m1", reason: "x", before_triage: {}, after_triage: {}, proposal_status: "ready" }, error: null }) }) }) }) })
        };
      }
      return {};
    });
  });

  it("routes a priority-only correction to a priority rule and keeps the Mail status", async () => {
    const { submitEmailTriageFeedback } = await import("./email-triage-feedback");
    await submitEmailTriageFeedback("u1", "m1", {
      reason: "This digest is more important to me.", clientRequestId: "req-1",
      before: { ...base }, after: { ...base, priority: "high" }
    } as never);
    expect(mocks.propose).toHaveBeenCalledTimes(1);
    expect(mocks.propose.mock.calls[0][1].target).toEqual({ kind: "priority", priority: "high" });
  });

  it.each([
    { queue: "to_do" },
    { flags: ["risk"] },
    { dueAt: "2026-07-24T09:00:00.000Z" }
  ])("keeps the workflow target when priority changes alongside %j", async (change) => {
    const { submitEmailTriageFeedback } = await import("./email-triage-feedback");
    const before = { ...base, queue: "needs_reply" };
    await submitEmailTriageFeedback("u1", "m1", {
      reason: "I changed more than priority.", clientRequestId: "req-mixed",
      before, after: { ...before, priority: "high", ...change }
    } as never);

    expect(mocks.propose.mock.calls[0][1].target).toEqual({ kind: "workflow", view: "suggestions" });
  });

  it("still routes a queue change to its workflow target", async () => {
    const { submitEmailTriageFeedback } = await import("./email-triage-feedback");
    await submitEmailTriageFeedback("u1", "m1", {
      reason: "This should be waiting for a reply.", clientRequestId: "req-2",
      before: { ...base }, after: { ...base, queue: "waiting" }
    } as never);
    expect(mocks.propose.mock.calls[0][1].target).toEqual({ kind: "workflow", view: "waiting" });
  });
});
