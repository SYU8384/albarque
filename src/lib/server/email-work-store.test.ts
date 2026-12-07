vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
  aiJobAdmission: vi.fn().mockResolvedValue("run"),
  requireAiJobAdmission: vi.fn().mockResolvedValue(true),
}));
import { loadSuggestionContext } from "./work-suggestion-store";
import { personalAssessment } from "../work-suggestion-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectAgentRuntime } from "@/lib/agent-runtime";
import { ensureOpenClawUserBinding } from "./openclaw-bindings";
import { recordAgentUsageEvent } from "./agent-usage";
import { getWorkspaceForUser } from "./workspace-store";
import {
  processEmailWorkExtractionJobs,
  buildEmailWorkMutations,
  proposalDropReason,
  isReminderStyleNoteTitle,
  plausibleContactLabel,
  createEmailWorkReviewPacket,
  reassessEmailTaskSuggestions,
  emailWorkApiErrorResponse,
  getEmailWorkExtractionOperatorMetrics,
  scheduleEmailWorkExtractionKick
} from "./email-work-store";

const mocks = vi.hoisted(() => ({
  afterCallbacks: [] as Array<() => unknown>
}));

vi.mock("next/server", () => ({
  after: (callback: () => unknown) => {
    mocks.afterCallbacks.push(callback);
  },
  NextRequest: class {},
  NextResponse: class {},
  __mockedMarker: true as const
}));

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: vi.fn()
}));

vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: vi.fn()
}));

vi.mock("./agent-usage", () => ({
  recordAgentUsageEvent: vi.fn()
}));

vi.mock("./workspace-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspace-store")>();
  return {
    ...actual,
    getWorkspaceForUser: vi.fn()
  };
});

function makeReadChain(rows: unknown[]) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    gte: () => chain,
    order: () => chain,
    limit: () => chain,
    then: (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(onFulfilled)
  };
  return chain;
}

describe("email work extraction operator metrics", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aggregates job health, retry pressure, failures, and stale running jobs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));

    const db = {
      from: (table: string) => makeReadChain(table === "email_work_extraction_jobs" ? [
        {
          id: "job-pending",
          message_id: "message-1",
          status: "pending",
          attempts: 0,
          reason: "inbound",
          extraction_version: 2,
          run_after: "2026-06-20T10:00:00.000Z",
          updated_at: "2026-06-20T10:00:00.000Z"
        },
        {
          id: "job-running",
          message_id: "message-2",
          status: "running",
          attempts: 2,
          reason: "manual",
          extraction_version: 2,
          locked_at: "2026-06-20T11:30:00.000Z",
          updated_at: "2026-06-20T11:30:00.000Z"
        },
        {
          id: "job-failed",
          message_id: "message-3",
          status: "failed",
          attempts: 3,
          reason: "inbound",
          extraction_version: 2,
          last_error: "Runtime unavailable",
          updated_at: "2026-06-20T11:45:00.000Z"
        },
        {
          id: "job-dead",
          message_id: "message-5",
          status: "dead_lettered",
          attempts: 3,
          reason: "inbound",
          extraction_version: 2,
          last_error: "Runtime unavailable",
          updated_at: "2026-06-20T11:46:00.000Z"
        },
        {
          id: "job-succeeded",
          message_id: "message-4",
          status: "succeeded",
          attempts: 1,
          reason: "inbound",
          extraction_version: 2,
          completed_at: "2026-06-20T11:50:00.000Z",
          updated_at: "2026-06-20T11:50:00.000Z"
        }
      ] : [])
    };

    const metrics = await getEmailWorkExtractionOperatorMetrics({ since: "2026-06-20T00:00:00.000Z" }, db as never);

    expect(metrics.jobs).toMatchObject({
      total: 5,
      pending: 1,
      running: 1,
      succeeded: 1,
      failed: 1,
      deadLettered: 1,
      totalAttempts: 9,
      maxAttempts: 3,
      retryPressure: 3,
      oldestPendingAt: "2026-06-20T10:00:00.000Z",
      lastCompletedAt: "2026-06-20T11:50:00.000Z"
    });
    expect(metrics.jobs.staleRunning[0]).toMatchObject({ id: "job-running", messageId: "message-2" });
    expect(metrics.jobs.recentFailures[0]).toMatchObject({ id: "job-failed", error: "Runtime unavailable" });
    expect(metrics.reasons).toMatchObject({ inbound: 4, manual: 1 });
    expect(metrics.versions).toMatchObject({ "2": 5 });
  });
});

describe("createEmailWorkReviewPacket", () => {
  const runtimeRun = vi.fn();

  beforeEach(() => {
    runtimeRun.mockReset();
    vi.mocked(selectAgentRuntime).mockReturnValue({ run: runtimeRun } as never);
    vi.mocked(ensureOpenClawUserBinding).mockResolvedValue(null as never);
    vi.mocked(getWorkspaceForUser).mockResolvedValue({
      localePreference: "en",
      onboardingComplete: true,
      pendingMutations: [],
      connectors: [],
      emailDrafts: [],
      emailMessages: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      chatMessages: [],
      memoryCandidates: [],
      memoryFacts: [],
      contacts: [],
      opportunities: [],
      tasks: [],
      calendarItems: [],
      plans: []
    } as never);
    vi.mocked(recordAgentUsageEvent).mockResolvedValue(undefined);
  });

  it("drains retired backfill jobs successfully without inference or message reads", async () => {
    const rpc = vi.fn(async (name: string) => ({ data: name === "om_claim_email_work_jobs" ? [{
      id: "retired-job", user_id: "user-1", message_id: "message-1",
      kind: "proposal_extraction", reason: "proposal_backfill"
    }] : null, error: null }));
    const from = vi.fn(() => { throw new Error("Retired jobs must not read messages or policies"); });
    expect(await processEmailWorkExtractionJobs(1, { rpc, from } as never)).toEqual([
      { jobId: "retired-job", ok: true, skipped: true }
    ]);
    expect(rpc).toHaveBeenCalledWith("om_complete_email_work_extraction_job", { p_job_id: "retired-job" });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(from).not.toHaveBeenCalled();
    expect(runtimeRun).not.toHaveBeenCalled();
  });

  it("advances an HTML-only round-trip ticket from FYI to two independently reviewable calendar proposals", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    try {
      const db = makeEmailWorkDb();
      const outbound = [
        "Depart 11:10 Tue, Dec 22 Tokyo Narita Airport T2",
        "Arrival 16:50 Tue, Dec 22 Don Mueang International Airport T1",
      ];
      const inbound = [
        "Depart 23:55 Mon, Jan 04 Don Mueang International Airport T1",
        "Arrival 08:00 Tue, Jan 05 Tokyo Narita Airport T2",
      ];
      Object.assign(db.rows.email_messages[0], {
        subject: "【Ticket Issued】 Tokyo–Bangkok",
        sender: "system@tickets.example",
        received_at: "2026-12-06T02:00:00Z",
        triage_queue: "fyi",
        triage_disposition: "inbox",
        triage_priority: "low",
        text_body: null,
        html_body: [...outbound, "XJ603", ...inbound, "XJ600"].map(line => `<div>${line}</div>`).join(""),
      });
      const originalRpc = db.rpc;
      db.rpc = vi.fn(async (name = "", args?: Record<string, unknown>) => name === "om_claim_email_work_jobs"
        ? { data: [{ id: "flight-job", user_id: "user-1", message_id: "message-1", kind: "proposal_extraction", reason: "inbound" }], error: null } as never
        : originalRpc(name, args));

      const flight = (id: string, title: string, startsAt: string, endsAt: string, evidence: string[]) => ({
        id, kind: "calendar_item", title, reason: "Issued flight ticket", evidence,
        calendarItem: { title, kind: "other", startsAt, endsAt, endsAtQuote: evidence[1], allDay: false },
      });
      const flights = [
        flight("xj603", "XJ603 Tokyo to Bangkok", "2026-12-22T11:10:00+09:00", "2026-12-22T16:50:00+07:00", outbound),
        flight("xj600", "XJ600 Bangkok to Tokyo", "2027-01-04T23:55:00+07:00", "2027-01-05T08:00:00+09:00", inbound),
      ];
      runtimeRun.mockResolvedValueOnce({ emailWorkspaceProposal: {
        packetTitle: "Confirmed flights", summary: "Round trip", reason: "Issued ticket", existingMatches: [],
        proposals: [...flights, flight("missing", "Unverified leg", "2027-01-05T12:00:00+09:00", "2027-01-05T13:00:00+09:00",
          ["Depart 12:00", "Arrival 13:00"])],
      } });

      const [result] = await processEmailWorkExtractionJobs(1, db as never);
      expect(result).toMatchObject({ jobId: "flight-job", ok: true });
      const request = runtimeRun.mock.calls[0][1];
      expect(request.backgroundPrompt).toContain("one independent calendar_item per upcoming confirmed leg");
      expect(request.backgroundPrompt).toContain("each airport's own offset");
      expect(request.backgroundPrompt).toContain(inbound[1]);
      const mutations = db.rows.pending_workspace_mutations.filter(row => row.kind === "create_calendar_item");
      expect(mutations).toHaveLength(2);
      expect(mutations.map(row => row.payload)).toEqual(expect.arrayContaining(flights.map(({ calendarItem }) =>
        expect.objectContaining({ calendarItem: expect.objectContaining({
          title: calendarItem.title, startsAt: calendarItem.startsAt, endsAt: calendarItem.endsAt,
        }) }))));
      expect(db.rows.workspace_proposal_batches.filter(row => row.primary_item_kind === "create_calendar_item")).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("continues ordinary inbound extraction without a proposal policy", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    try {
      const db = makeEmailWorkDb();
      const originalRpc = db.rpc;
      db.rpc = vi.fn(async (...args: unknown[]) => args[0] === "om_claim_email_work_jobs"
        ? { data: [{ id: "inbound-job", user_id: "user-1", message_id: "message-1", kind: "proposal_extraction", reason: "inbound" }], error: null } as never
        : originalRpc());
      runtimeRun.mockResolvedValueOnce(summaryOnlyProposal());
      expect(await processEmailWorkExtractionJobs(1, db as never)).toEqual([{ jobId: "inbound-job", ok: true }]);
      expect(runtimeRun).toHaveBeenCalledTimes(1);
      expect(db.rpc).toHaveBeenCalledWith("om_complete_email_work_extraction_job", { p_job_id: "inbound-job" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("skips queued proposal_extraction without calling the LLM when the email is no longer eligible", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    try {
      const db = makeEmailWorkDb({
        email_messages: [{
          ...makeEmailWorkDb().rows.email_messages[0],
          triage_queue: "fyi",
          triage_disposition: "inbox",
          triage_priority: "low",
        }],
      });
      const originalRpc = db.rpc;
      db.rpc = vi.fn(async (...args: unknown[]) => args[0] === "om_claim_email_work_jobs"
        ? { data: [{ id: "fyi-job", user_id: "user-1", message_id: "message-1", kind: "proposal_extraction", reason: "inbound" }], error: null } as never
        : originalRpc());
      expect(await processEmailWorkExtractionJobs(1, db as never)).toEqual([{ jobId: "fyi-job", ok: true, skipped: true }]);
      expect(runtimeRun).not.toHaveBeenCalled();
      expect(db.rpc).toHaveBeenCalledWith("om_complete_email_work_extraction_job", { p_job_id: "fyi-job" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("defers queued proposal_extraction while the AI runtime is missing instead of completing it unread", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    try {
      const capabilities = await import("@/lib/server/ai-capabilities");
      vi.mocked(capabilities.requireAiJobAdmission).mockRejectedValueOnce(new Error("LLM_BLOCKED: runtime_setup_required"));
      const db = makeEmailWorkDb();
      const originalRpc = db.rpc;
      db.rpc = vi.fn(async (...args: unknown[]) => args[0] === "om_claim_email_work_jobs"
        ? { data: [{ id: "waiting-job", user_id: "user-1", message_id: "message-1", kind: "proposal_extraction", reason: "inbound" }], error: null } as never
        : originalRpc());
      const [result] = await processEmailWorkExtractionJobs(1, db as never);
      expect(result).toMatchObject({ jobId: "waiting-job", ok: false });
      expect(runtimeRun).not.toHaveBeenCalled();
      expect(db.rpc).toHaveBeenCalledWith("om_defer_llm_job", { p_table: "email_work_extraction_jobs", p_job_id: "waiting-job", p_reason: "LLM_BLOCKED: runtime_setup_required" });
      expect(db.rpc).not.toHaveBeenCalledWith("om_complete_email_work_extraction_job", { p_job_id: "waiting-job" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not return a superseded batch when regenerating proposals for a source email", async () => {
    const db = makeEmailWorkDb({
      workspace_proposal_sources: [{ user_id: "user-1", proposal_batch_id: "old-superseded", email_message_id: "message-1" }],
      workspace_proposal_batches: [{
        id: "old-superseded",
        user_id: "user-1",
        source_type: "email",
        source_id: "message-1",
        source_message_id: "message-1",
        title: "Old proposal",
        summary: "Old summary",
        reason: "Old reason",
        confidence: 0.8,
        dedupe_key: "old-dedupe",
        canonical_identity_key: "create_note:old",
        primary_item_kind: "create_note",
        topic_key: "old",
        canonicalized_at: "2026-11-01T00:00:00.000Z",
        status: "superseded",
      }],
    });
    runtimeRun.mockResolvedValueOnce(summaryOnlyProposal());
    expect(await createEmailWorkReviewPacket("user-1", "message-1", db as never)).toBeUndefined();
    expect(runtimeRun).toHaveBeenCalledTimes(1);
  });

  it("skips paid inference for unchanged current assessments and duplicate queued work", async () => {
    const db = makeEmailWorkDb({pending_workspace_mutations:[{id:"task-existing",user_id:"user-1",proposal_batch_id:"p",kind:"create_task",payload:{id:"task-existing",kind:"create_task",task:{title:"Verify records",sourceEmailMessageId:"message-1"}}}]});
    const context = await loadSuggestionContext("user-1","message-1",db as never);
    db.rows.work_suggestion_assessments.push({user_id:"user-1",proposal_id:"p",mutation_id:"task-existing",context_fingerprint:context.fingerprint,assessment:personalAssessment()});
    await reassessEmailTaskSuggestions("user-1","message-1",db as never);
    await reassessEmailTaskSuggestions("user-1","message-1",db as never);
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(db.rows.work_suggestion_assessments[0].context_fingerprint).toBe(context.fingerprint);
  });

  it("retains existing assessments when the LLM is unavailable or reassessment is incomplete", async () => {
    const assessment = personalAssessment();
    const db = makeEmailWorkDb({
      pending_workspace_mutations: [{ id: "task-existing", user_id: "user-1", proposal_batch_id: "p", kind: "create_task", payload: { id: "task-existing", kind: "create_task", task: { title: "Verify records", sourceEmailMessageId: "message-1" } } }],
      work_suggestion_assessments: [{ user_id: "user-1", proposal_id: "p", mutation_id: "task-existing", assessment }]
    });
    runtimeRun.mockRejectedValueOnce(new Error("OpenClaw unavailable"));
    await expect(reassessEmailTaskSuggestions("user-1","message-1",db as never)).rejects.toThrow("unavailable");
    runtimeRun.mockResolvedValueOnce(summaryOnlyProposal());
    await expect(reassessEmailTaskSuggestions("user-1","message-1",db as never)).rejects.toThrow("Incomplete");
    expect(db.rows.work_suggestion_assessments[0].assessment).toEqual(assessment);
    expect(db.rows.pending_workspace_mutations).toHaveLength(1);
  });

  it("does not turn an optional decision invitation into a standalone Task", async () => {
    const db=makeEmailWorkDb();
    db.rows.email_messages[0].text_body="You are invited to the project review on September 17.";
    const title="Decide whether to join the project review";
    const explanation="The email describes a project review. We can weigh whether participating would be useful.";
    runtimeRun.mockResolvedValueOnce({emailWorkspaceProposal:{packetTitle:title,summary:explanation,reason:"Relevant invitation",existingMatches:[],proposals:[{id:"decide",kind:"task",title,reason:"Relevant invitation",confidence:0.9,evidence:["You are invited to the project review on September 17."],task:{title},suggestionAssessment:personalAssessment({title,explanation,helpKind:"decide",ownership:"none",ownershipEvidence:[],relevanceEvidence:[{messageId:"message-1",quote:"You are invited to the project review on September 17."}],basis:"optional_opportunity",destination:"consider"})}]}});
    await createEmailWorkReviewPacket("user-1","message-1",db as never);
    expect(db.rows.work_suggestion_assessments).toHaveLength(0);
    expect(db.rows.pending_workspace_mutations.filter(row => row.kind === "create_task")).toHaveLength(0);
    const request=runtimeRun.mock.calls[0][0];
    expect(request.userMessage).toContain('offer "Decide whether..."');
    expect(request.userMessage).toContain("Never invent interests, goals, schedule conflicts, or commitments");
    expect(request.userMessage).toContain("No useful proposal is a successful empty proposals array");
  });

  it("does not promote a fabricated quotation supplied by the model", async () => {
    const db = makeEmailWorkDb();
    runtimeRun.mockResolvedValueOnce({ emailWorkspaceProposal: {
      packetTitle: "Verification", summary: "Verification", reason: "Verification", existingMatches: [],
      proposals: [{ id: "verify", kind: "task", title: "Verify records", reason: "Request", confidence: 0.9, evidence: ["unverified"],
        task: { title: "Verify records" }, suggestionAssessment: personalAssessment() }]
    } });
    await createEmailWorkReviewPacket("user-1","message-1",db as never);
    expect(db.rows.pending_workspace_mutations.filter(row => row.kind === "create_task")).toHaveLength(0);
  });

  it("stores concrete relationship and project mutations without a standalone Task", async () => {
    const db = makeEmailWorkDb();
    runtimeRun.mockResolvedValueOnce({
      emailWorkspaceProposal: {
        packetTitle: "RA project on China",
        summary: "Capture collaborators, the research project, and the verification task.",
        reason: "The thread is recurring research work.",
        confidence: 0.9,
        existingMatches: [],
        proposals: [
          {
            id: "daichi",
            kind: "relationship",
            title: "Daichi Morita",
            summary: "PI at Hollin WIAS involved in the China RA project.",
            reason: "The sender is a recurring project collaborator.",
            evidence: ["From: morita.daichi@gmail.com"],
            confidence: 0.9,
            relationship: {
              label: "Daichi Morita",
              email: "morita.daichi@gmail.com",
              organization: "Hollin WIAS",
              entityType: "person"
            }
          },
          {
            id: "yuan",
            kind: "relationship",
            title: "Yifan Xu",
            summary: "Co-PI at Okayama University.",
            reason: "The email names Yifan Xu as a co-PI collaborator.",
            evidence: ["Thread includes Yifan Xu (co-PI, Okayama University)."],
            confidence: 0.85,
            relationship: {
              label: "Yifan Xu",
              organization: "Okayama University",
              entityType: "person"
            }
          },
          {
            id: "china-project",
            kind: "project",
            title: "RA project on China",
            summary: "Ongoing research collaboration about China.",
            reason: "The thread describes a multi-month research collaboration.",
            evidence: ["Subject: RA in projects on China"],
            confidence: 0.88,
            project: {
              title: "RA project on China",
              status: "active",
              summary: "Research collaboration with recurring deliverables."
            }
          },
          {
            suggestionAssessment: personalAssessment({ ownershipEvidence: [{ messageId: "message-1", quote: "Please fill the exist column before the match-level comparison." }], relevanceEvidence: [{ messageId: "message-1", quote: "Please fill the exist column before the match-level comparison." }] }),
            id: "verify-exist",
            kind: "task",
            projectProposalId: "china-project",
            title: "Verify exist column before match-level comparison",
            summary: "Fill the exist column and clean related title/comment fields.",
            reason: "The email asks for verification before evidence can be claimed.",
            evidence: ["Fill the exist column before match-level comparison."],
            confidence: 0.87,
            task: {
              title: "Verify exist column before match-level comparison",
              priority: "high"
            }
          }
        ]
      }
    });

    const packet = await createEmailWorkReviewPacket("user-1", "message-1", db as never);

    expect(packet!.mutations).toHaveLength(1);
    expect(db.rows.workspace_proposal_batches.length).toBe(3);
    expect(db.rows.pending_workspace_mutations.filter(row => (row.payload as {contact?:{entityType?:string}})?.contact?.entityType === "organization")).toHaveLength(0);
    expect(db.rows.workspace_proposal_batches.every((row) => row.canonicalized_at)).toBe(true);
    expect(db.rows.pending_workspace_mutations).toHaveLength(
      db.rows.workspace_proposal_batches.length,
    );
    expect(
      new Set(db.rows.pending_workspace_mutations.map((row) => row.proposal_batch_id)).size,
    ).toBe(db.rows.pending_workspace_mutations.length);
    expect(db.rows.workspace_proposal_sources).toHaveLength(
      db.rows.workspace_proposal_batches.length,
    );
    const projectMutation = db.rows.pending_workspace_mutations.find(
      (row) => row.kind === "create_plan",
    );
    const taskMutation = db.rows.pending_workspace_mutations.find(
      (row) => row.kind === "create_task",
    );
    expect(projectMutation).toBeDefined();
    expect(taskMutation).toBeUndefined();
  });

  it("accepts a valid empty extraction without retrying or inserting a batch", async () => {
    const db = makeEmailWorkDb();
    runtimeRun.mockResolvedValueOnce(summaryOnlyProposal());
    expect(await createEmailWorkReviewPacket("user-1", "message-1", db as never)).toBeUndefined();
    expect(db.rows.workspace_proposal_batches).toHaveLength(0);
    expect(db.rows.pending_workspace_mutations).toHaveLength(0);
    expect(runtimeRun).toHaveBeenCalledTimes(1);
  });

  it("repairs an existing pending empty packet in place", async () => {
    const db = makeEmailWorkDb({
      workspace_proposal_batches: [{
        id: "batch-empty",
        user_id: "user-1",
        source_type: "email",
        source_id: "message-1",
        source_message_id: "message-1",
        title: "Old empty packet",
        summary: "Old summary",
        reason: "Old reason",
        confidence: 0.4,
        dedupe_key: "email-work:v3:conversation:message-1",
        status: "pending",
        suppress_rule_key: null,
        created_at: "2026-07-10T00:00:00.000Z",
        updated_at: "2026-07-10T00:00:00.000Z",
        resolved_at: null
      }]
    });
    runtimeRun.mockResolvedValueOnce({
        emailWorkspaceProposal: {
          packetTitle: "RA project on China",
          summary: "Repair with concrete work records.",
          reason: "The email has durable work entities.",
          confidence: 0.9,
          existingMatches: [],
          proposals: [
            {
              id: "china-project",
              kind: "project",
              title: "Create project",
              reason: "The thread is ongoing project work.",
              evidence: ["Subject: RA in projects on China"],
              project: { title: "Create project", status: "active" }
            },
            {
              suggestionAssessment: personalAssessment({ ownershipEvidence: [{ messageId: "message-1", quote: "Please fill the exist column before the match-level comparison." }], relevanceEvidence: [{ messageId: "message-1", quote: "Please fill the exist column before the match-level comparison." }] }),
            id: "verify-exist",
              kind: "task",
              title: "Create task",
              reason: "The email asks for verification.",
              evidence: ["Fill the exist column."],
              confidence: 0.8,
              task: { title: "Create task", priority: "high" }
            }
          ]
        }
      });

    const packet = await createEmailWorkReviewPacket("user-1", "message-1", db as never);

    expect(packet!.id).not.toBe("batch-empty");
    expect(db.rows.workspace_proposal_batches).toHaveLength(2);
    expect(db.rows.workspace_proposal_batches[0]).toMatchObject({
      id: "batch-empty",
      title: "Old empty packet",
      status: "pending",
    });
    expect(
      db.rows.workspace_proposal_batches.slice(1).every((row) => row.canonicalized_at),
    ).toBe(true);
    expect(
      db.rows.pending_workspace_mutations.map((row) => row.proposal_batch_id),
    ).not.toContain("batch-empty");
    expect(
      new Set(db.rows.pending_workspace_mutations.map((row) => row.proposal_batch_id)).size,
    ).toBe(1);
    expect(packet!.mutations).toHaveLength(1);
    expect(JSON.stringify(packet!.mutations)).not.toContain('"title":"Create project"');
    expect(JSON.stringify(packet!.mutations)).not.toContain('"title":"Create task"');
  });
  it("retains the owner-edited proposal while a different source observation awaits identity admission", async () => {
    const db = makeEmailWorkDb({
      workspace_proposal_batches: [{
        id: "proposal-project",
        user_id: "user-1",
        source_type: "email",
        source_id: "older-message",
        source_message_id: "older-message",
        title: "Create project: My edited China project",
        summary: "Existing summary",
        reason: "Existing reason",
        confidence: 0.8,
        dedupe_key: "canonical:create_plan:alias:ra project on china:proposal-project",
        canonical_identity_key: "create_plan:alias:ra project on china",
        primary_item_kind: "create_plan",
        topic_key: "alias:ra project on china",
        canonicalized_at: "2026-07-09T00:00:00.000Z",
        proposal_revision: 3,
        user_edited_fields: ["title"],
        status: "pending",
        created_at: "2026-07-09T00:00:00.000Z",
        updated_at: "2026-07-09T00:00:00.000Z",
      }],
      pending_workspace_mutations: [{
        id: "mutation-existing",
        user_id: "user-1",
        kind: "create_plan",
        proposal_batch_id: "proposal-project",
        sequence_no: 1,
        selected: true,
        user_edited_fields: ["title"],
        payload: {
          id: "mutation-existing",
          kind: "create_plan",
          proposalBatchId: "proposal-project",
          sequenceNo: 1,
          selected: true,
          plan: {
            title: "My edited China project",
            kind: "other",
            status: "active",
            goalIds: [],
            summary: "Existing summary",
          },
        },
      }],
    });
    runtimeRun.mockResolvedValueOnce({
      emailWorkspaceProposal: {
        packetTitle: "RA project on China",
        summary: "New evidence summary.",
        reason: "The email corroborates this project.",
        confidence: 0.9,
        existingMatches: [],
        proposals: [{
          id: "china-project",
          kind: "project",
          title: "RA project on China",
          reason: "The email corroborates this project.",
          evidence: ["Subject: RA in projects on China"],
          project: {
            title: "RA project on China",
            status: "active",
            summary: "New evidence summary.",
          },
        }],
      },
    });

    const packet = await createEmailWorkReviewPacket("user-1", "message-1", db as never);

    expect(db.rows.workspace_proposal_batches).toHaveLength(2);
    expect(db.rows.pending_workspace_mutations[0].payload).toMatchObject({
      id: "mutation-existing",
      plan: {title: "My edited China project", summary: "Existing summary"},
    });
    expect(packet!.mutations[0]).toMatchObject({
      plan: {title: "RA project on China", summary: "New evidence summary."},
    });
    expect(db.rows.workspace_proposal_sources).toHaveLength(1);
    expect(db.rows.workspace_proposal_batches[0].proposal_revision).toBe(3);
  });

  it("merges follow-up thread email calendar updates into the existing open calendar proposal", async () => {
    const db = makeEmailWorkDb({
      email_messages: [
        {
          id: "message-1",
          user_id: "user-1",
          provider: "gmail",
          route_key: "main",
          sender: "Clara <prescott@hollin.jp>",
          recipients: ["wen@example.com"],
          cc: [],
          bcc: [],
          subject: "Joint seminar presentations tomorrow",
          text_body: "On December 1, let's aim to get there at 10:30 in the classroom.",
          html_body: null,
          message_id: "<m1@example.com>",
          gmail_thread_id: "thread-seminar",
          references_header: [],
          in_reply_to: null,
          attachment_summaries: [],
          verification_matched: true,
          triage_priority: "normal",
          triage_summary: "Joint seminar on Dec 1.",
          triage_reason: "Schedule update.",
          card_preview: "",
          dkim_domain: "hollin.jp",
          list_id: null,
          received_at: "2026-11-23T00:11:18.000Z",
        },
        {
          id: "message-2",
          user_id: "user-1",
          provider: "gmail",
          route_key: "main",
          sender: "Clara <prescott@hollin.jp>",
          recipients: ["wen@example.com"],
          cc: [],
          bcc: [],
          subject: "Re: Joint seminar presentations tomorrow",
          text_body: "Lin's presentation slot is 11:30-12:20.",
          html_body: null,
          message_id: "<m2@example.com>",
          gmail_thread_id: "thread-seminar",
          references_header: ["<m1@example.com>"],
          in_reply_to: "<m1@example.com>",
          attachment_summaries: [],
          verification_matched: true,
          triage_priority: "normal",
          triage_summary: "Presentation slot confirmed.",
          triage_reason: "Schedule clarification.",
          card_preview: "",
          dkim_domain: "hollin.jp",
          list_id: null,
          received_at: "2026-11-23T06:00:47.000Z",
        },
      ],
    });

    runtimeRun.mockResolvedValueOnce({
      emailWorkspaceProposal: {
        packetTitle: "Joint seminar presentations",
        summary: "Date confirmed, arrival around 10:30.",
        reason: "Date confirmed.",
        confidence: 0.9,
        existingMatches: [],
        proposals: [{
          id: "cal-1",
          kind: "calendar_item",
          title: "Joint seminar presentations",
          reason: "Date confirmed.",
          evidence: ["On December 1, let's aim to get there at 10:30 in the classroom."],
          confidence: 0.9,
          calendarItem: {
            title: "Joint seminar presentations",
            kind: "other",
            startsAt: "2026-12-01T00:00:00+09:00",
            allDay: true,
            location: "classroom",
          },
        }],
      },
    });
    await createEmailWorkReviewPacket("user-1", "message-1", db as never);
    expect(db.rows.workspace_proposal_batches).toHaveLength(1);

    runtimeRun.mockResolvedValueOnce({
      emailWorkspaceProposal: {
        packetTitle: "Joint seminar presentations",
        summary: "Lin's presentation slot is 11:30-12:20.",
        reason: "Arrival time and slot confirmed.",
        confidence: 0.95,
        existingMatches: [],
        proposals: [{
          id: "cal-2",
          kind: "calendar_item",
          title: "Joint seminar presentations",
          reason: "Arrival time and slot confirmed.",
          evidence: ["Lin's presentation slot is 11:30-12:20."],
          confidence: 0.95,
          calendarItem: {
            title: "Joint seminar presentations",
            kind: "call",
            startsAt: "2026-12-01T10:30:00+09:00",
            endsAt: "2026-12-01T12:20:00+09:00",
            allDay: false,
            notes: "Lin's slot 11:30-12:20.",
          },
        }],
      },
    });
    const packet = await createEmailWorkReviewPacket("user-1", "message-2", db as never);
    expect(db.rows.workspace_proposal_batches).toHaveLength(1);
    expect(db.rows.workspace_proposal_sources).toHaveLength(2);
    expect(packet?.mutations[0]).toMatchObject({
      kind: "create_calendar_item",
      calendarItem: {
        title: "Joint seminar presentations",
        startsAt: "2026-12-01T10:30:00+09:00",
        endsAt: "2026-12-01T12:20:00+09:00",
        allDay: false,
        location: "classroom",
        notes: "Lin's slot 11:30-12:20.",
      },
    });
  });

});

describe("buildEmailWorkMutations self-proposal guard", () => {
  function baseMessage(sender: string) {
    return {
      id: "message-self",
      user_id: "user-1",
      provider: "gmail",
      route_key: "main",
      sender,
      recipients: ["wen@example.com"],
      cc: [],
      bcc: [],
      subject: "Arbitration data",
      text_body: "Prepared research data for v3.",
      html_body: null,
      message_id: "<self@example.com>",
      references_header: [],
      in_reply_to: null,
      attachment_summaries: [],
      verification_matched: true,
      triage_priority: "normal",
      triage_summary: "Research data.",
      triage_reason: "Durable work.",
      card_preview: "",
      dkim_domain: "gmail.com",
      list_id: null,
      received_at: "2026-08-31T00:00:00.000Z"
    } as never;
  }

  function selfProposal() {
    return {
      packetTitle: "Self proposal",
      summary: "The agent proposed the user as a relationship.",
      reason: "Hallucinated role mapping.",
      confidence: 0.9,
      existingMatches: [],
      proposals: [
        {
          kind: "relationship",
          title: "Lin Qi Mo (Research Assistant)",
          reason: "Sender is the user themselves.",
          evidence: ["From: linwen@gmail.com"],
          confidence: 0.9,
          relationship: {
            label: "Lin Qi Mo (Research Assistant)",
            email: "linwen@gmail.com",
            entityType: "person"
          }
        }
      ]
    } as never;
  }

  it("drops relationship proposals whose email matches a connected account of the user", async () => {
    const db = makeEmailWorkDb({
      email_connectors: [{ user_id: "user-1", provider: "gmail", from_email: "linwen@gmail.com", auth_method: "oauth", status: "connected" }]
    });
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Lin Qi Mo <linwen@gmail.com>") as never, "batch-1", selfProposal(), db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_contact" || mutation.kind === "update_contact")).toHaveLength(0);
  });

  it("keeps relationship proposals for third-party senders", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Daichi Morita <morita.daichi@gmail.com>") as never, "batch-1", {
      packetTitle: "Third party",
      summary: "",
      reason: "Counterparty.",
      existingMatches: [],
      proposals: [
        {
          kind: "relationship",
          title: "Daichi Morita",
          reason: "Counterparty.",
          evidence: ["From: morita.daichi@gmail.com"],
          relationship: { label: "Daichi Morita", email: "morita.daichi@gmail.com", entityType: "person" }
        }
      ]
    } as never, db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_contact")).toHaveLength(1);
    const person=mutations.find(mutation=>mutation.kind==="create_contact");
    if(person?.kind!=="create_contact")throw Error();
    expect(person.contact.organization).toBeUndefined();
  });

  it("keeps an untimed all-day placeholder event as a single-day calendar proposal", async () => {
    const db = makeEmailWorkDb({});
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Kenta <k.noguchi@marlow.jp>") as never, "batch-1", {
      packetTitle: "Joint seminar dinner", summary: "", reason: "Date confirmed, time not.", existingMatches: [],
      proposals: [{
        kind: "calendar_item", title: "Joint seminar dinner", reason: "Dinner planned for December 18; time not confirmed.",
        evidence: ["planning a joint seminar dinner for Friday, December 18"],
        calendarItem: { title: "Joint seminar dinner", kind: "other", startsAt: "2026-12-18T00:00:00+09:00", endsAt: "2026-12-19T00:00:00+09:00", allDay: true, notes: "Time not confirmed yet." },
      }],
    } as never, db as never);
    const event = mutations.find(mutation => mutation.kind === "create_calendar_item");
    if (event?.kind !== "create_calendar_item") throw Error("Expected a calendar proposal.");
    expect(event.calendarItem).toMatchObject({ title: "Joint seminar dinner", kind: "other", allDay: true, startsAt: "2026-12-18T00:00:00+09:00", notes: "Time not confirmed yet." });
    expect(event.calendarItem.endsAt).toBeUndefined();
  });

  it("still drops a calendar proposal that has no usable start", async () => {
    const db = makeEmailWorkDb({});
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Kenta <k.noguchi@marlow.jp>") as never, "batch-1", {
      packetTitle: "Dinner", summary: "", reason: "No date.", existingMatches: [],
      proposals: [{ kind: "calendar_item", title: "Dinner", reason: "No date.", evidence: ["dinner"], calendarItem: { title: "Dinner", allDay: true } }],
    } as never, db as never);
    expect(mutations.filter(mutation => mutation.kind === "create_calendar_item")).toHaveLength(0);
  });

  describe("one event, one suggestion (step 7c)", () => {
    const dinner = {
      packetTitle: "Design review", summary: "", reason: "Invitation.", existingMatches: [],
      proposals: [
        { kind: "calendar_item", title: "Design review", reason: "Invitation.", evidence: ["Design review"],
          calendarItem: { title: "Design review", kind: "call", startsAt: "2027-01-12T15:00:00Z", endsAt: "2027-01-12T16:00:00Z" } },
        { kind: "relationship", title: "Lead", reason: "Organizer.", evidence: ["From: lead@example.org"],
          relationship: { label: "Lead", email: "lead@example.org", entityType: "person" } },
      ],
    } as never;

    it("proposes no calendar item for a message whose invite was parsed, and keeps the rest", async () => {
      const db = makeEmailWorkDb({ email_calendar_invites: [
        { user_id: "user-1", message_id: "message-self", method: "REQUEST" },
      ] } as never);
      const mutations = await buildEmailWorkMutations("user-1", baseMessage("Lead <lead@example.org>") as never, "batch-1", dinner, db as never);
      expect(mutations.some(mutation => mutation.kind === "create_calendar_item")).toBe(false);
      expect(mutations.some(mutation => mutation.kind === "create_contact")).toBe(true);
    });

    it("recognises an invite from the message's own calendar part", async () => {
      const db = makeEmailWorkDb({ email_calendar_invites: [] } as never);
      const message = { ...(baseMessage("Lead <lead@example.org>") as object), attachment_summaries: [
        { id: "a1", filename: "invite.ics", contentType: "text/calendar", calendarMethod: "REQUEST" },
      ] };
      const mutations = await buildEmailWorkMutations("user-1", message as never, "batch-1", dinner, db as never);
      expect(mutations.some(mutation => mutation.kind === "create_calendar_item")).toBe(false);
    });

    it("ignores another user's invite row and a plain add-to-calendar file", async () => {
      const db = makeEmailWorkDb({ email_calendar_invites: [
        { user_id: "user-2", message_id: "message-self", method: "REQUEST" },
      ] } as never);
      const message = { ...(baseMessage("Lead <lead@example.org>") as object), attachment_summaries: [
        { id: "a1", filename: "event.ics", contentType: "text/calendar", calendarMethod: "PUBLISH" },
      ] };
      const mutations = await buildEmailWorkMutations("user-1", message as never, "batch-1", dinner, db as never);
      expect(mutations.some(mutation => mutation.kind === "create_calendar_item")).toBe(true);
    });
  });

  it("traces why a proposal was dropped without logging any email content", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const db = makeEmailWorkDb({});
      await buildEmailWorkMutations("user-1", baseMessage("Kenta <k.noguchi@marlow.jp>") as never, "batch-1", {
        packetTitle: "Dinner", summary: "", reason: "No date.", existingMatches: [],
        proposals: [{ kind: "calendar_item", title: "Secret dinner title", reason: "No date.", evidence: ["private quote"], calendarItem: { title: "Secret dinner title", allDay: true } }],
      } as never, db as never);
      const lines = info.mock.calls.map(call => String(call[0]));
      expect(lines).toContain('[email-work] proposal_dropped {"messageId":"message-self","kind":"calendar_item","why":"calendar_item_without_valid_start"}');
      expect(lines.join("\n")).not.toMatch(/Secret dinner title|private quote|marlow\.jp/);
    } finally {
      info.mockRestore();
    }
  });

  it("names the drop reason for each kind of dropped proposal", () => {
    expect(proposalDropReason({ kind: "task" } as never)).toBe("standalone_tasks_retired");
    expect(proposalDropReason({ kind: "calendar_item", calendarItem: { startsAt: "not a date" } } as never)).toBe("calendar_item_without_valid_start");
    expect(proposalDropReason({ kind: "calendar_item", calendarItem: { startsAt: "2026-12-18T00:00:00+09:00" } } as never)).toBe("builder_returned_nothing");
    expect(proposalDropReason({ kind: "opportunity", title: "Review this month's Sakura Card payment" } as never)).toBe("opportunities_retired");
    expect(proposalDropReason({ kind: "note", title: "x", note: { title: "Review whether to keep Canva Pro before its December 18, 2026 renewal" } } as never)).toBe("reminder_not_a_note");
    expect(proposalDropReason({ kind: "note", note: { noteId: "n1", title: "Review notes" } } as never)).toBe("builder_returned_nothing");
  });

  it("tells reminder titles apart from reference notes", () => {
    for (const title of [
      "Review the MUJI exposure notice and stay alert for phishing.",
      "Review whether to keep Canva Pro before its December 18, 2026 renewal",
      "Create note: Decide on the Sakura payment",
      "Follow up with the landlord",
      "Stay alert for phishing",
      "確認：さくらカードの支払い",
      "检查续订",
    ]) expect(isReminderStyleNoteTitle(title), title).toBe(true);
    for (const title of [
      "Canva Pro plan details",
      "How to file the MyNa Portal application",
      "Research ideas from Morita",
      "Reviewer guidelines for the journal",
      "",
      undefined,
    ]) expect(isReminderStyleNoteTitle(title), String(title)).toBe(false);
  });

  it.each(["person", "organization"] as const)("does not turn a dated email summary into %s relationship context", async entityType => {
    const db = makeEmailWorkDb({});
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Clara <clara@example.com>") as never, "batch-1", {
      packetTitle: "Seminar reply", summary: "Clara confirmed attendance on October 8.", reason: "Recurring counterparty", existingMatches: [],
      proposals: [{ kind: "relationship", title: "Clara", summary: "Clara confirmed attendance on October 8.", reason: "Recurring counterparty", evidence: ["Clara"], relationship: { label: "Clara", email: "clara@example.com", organization: entityType === "organization" ? "Seminar office" : undefined, entityType } }],
    } as never, db as never);
    const contacts = mutations.filter(m => m.kind === "create_contact");
    expect(contacts.length).toBeGreaterThan(0);
    for (const contact of contacts) if (contact.kind === "create_contact") expect(contact.contact.relationshipSummary).toBe("");
  });

  it.each([
    ["a one-off agreement", "石田先生が契約変更後に開始する方針に同意", ""],
    ["the email summary", "Discussed the RA allocation timeline.", ""],
    ["lasting background", "Faculty contact for the RA allocation; prefers Japanese.", "Faculty contact for the RA allocation; prefers Japanese."]
  ])("keeps relationship context only when it is lasting: %s", async (_case, relationshipSummary, expected) => {
    const db = makeEmailWorkDb({});
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("ISHIDA Nao <nao.ishida@hollin.jp>") as never, "batch-1", {
      packetTitle: "RA allocation", summary: "Discussed the RA allocation timeline.", reason: "Counterparty.", existingMatches: [],
      proposals: [{ kind: "relationship", title: "ISHIDA Nao", summary: "Discussed the RA allocation timeline.", reason: "Counterparty.", evidence: ["ISHIDA Nao"], relationship: { label: "ISHIDA Nao", email: "nao.ishida@hollin.jp", entityType: "person", relationshipSummary } }]
    } as never, db as never);
    const person = mutations.find(mutation => mutation.kind === "create_contact");
    if (person?.kind !== "create_contact") throw Error();
    expect(person.contact.relationshipSummary).toBe(expected);
  });

  it("never names a person after the proposal's action title", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("ISHIDA Nao <nao.ishida@hollin.jp>") as never, "batch-1", {
      packetTitle: "RA allocation", summary: "", reason: "Counterparty.", existingMatches: [],
      proposals: [{ kind: "relationship", title: "Maintain contact with Ishida Nao for the RA allocation", reason: "Counterparty.", evidence: ["石田先生が契約変更後に開始する方針に同意"], relationship: { email: "nao.ishida@hollin.jp", entityType: "person" } }],
    } as never, db as never);
    const person = mutations.find(m => m.kind === "create_contact");
    if (person?.kind !== "create_contact") throw Error("expected a new person");
    expect(person.contact.label).toBe("ISHIDA Nao");
  });

  it("does not use the sender's name or address identity for a different named person", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Seminar House <seminar@example.com>") as never, "batch-1", {
      packetTitle: "Seminar House", summary: "", reason: "Applicant.", existingMatches: [],
      proposals: [{ kind: "relationship", title: "Follow up with the proxy applicant", reason: "Applicant.", evidence: ["6223haruto@fuji.hollin.jp"], relationship: { email: "6223haruto@fuji.hollin.jp", entityType: "person" } }],
    } as never, db as never);
    const person = mutations.find(m => m.kind === "create_contact");
    if (person?.kind !== "create_contact") throw Error("expected a new person");
    expect(person.contact.label).toBe("6223haruto@fuji.hollin.jp");
    expect(person.contact.identities?.some(identity => identity.value === "seminar@example.com")).toBe(false);
  });

  it("updates the existing card of the named person, not the sender's card", async () => {
    const db = makeEmailWorkDb({
      workspace_contacts: [
        { id: "sender-card", user_id: "user-1", label: "Daichi Morita", email: "morita.daichi@gmail.com", primary_email_normalized: "morita.daichi@gmail.com" },
        { id: "hale-card", user_id: "user-1", label: "Prof. HALE Ruo", email: "ruohale@gmail.com", primary_email_normalized: "ruohale@gmail.com" },
      ],
    });
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Daichi Morita <morita.daichi@gmail.com>") as never, "batch-1", {
      packetTitle: "SPSE TA", summary: "", reason: "Supervisor.", existingMatches: [],
      proposals: [{ kind: "relationship", title: "Keep Hale-sensei informed about the TA", reason: "Supervisor.", evidence: ["ruohale@gmail.com"], relationship: { email: "ruohale@gmail.com", entityType: "person" } }],
    } as never, db as never);
    const update = mutations.find(m => m.kind === "update_contact");
    if (update?.kind !== "update_contact") throw Error("expected an update");
    expect(update.contactId).toBe("hale-card");
    expect(update.patch.label).toBe("Prof. HALE Ruo");
  });

  it("links an organization written differently to the existing organization card", async () => {
    const db = makeEmailWorkDb({
      workspace_contacts: [{ id: "spse-card", user_id: "user-1", label: "Faculty of Urban Studies and Economics (SPSE)", entity_type: "organization", localized_labels: {}, parent_organization_id: null }],
    });
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Clara Prescott <prescott@hollin.jp>") as never, "batch-1", {
      packetTitle: "Seminar", summary: "", reason: "Colleague.", existingMatches: [],
      proposals: [{ kind: "relationship", title: "Clara Prescott", reason: "Colleague.", evidence: ["School of Urban Studies & Economics, Hollin University"], relationship: { label: "Clara Prescott", email: "prescott@hollin.jp", organization: "School of Urban Studies & Economics, Hollin University", entityType: "person" } }],
    } as never, db as never);
    const person = mutations.find(m => m.kind === "create_contact");
    if (person?.kind !== "create_contact") throw Error("expected a new person");
    expect(person.contact.organizationContactId).toBe("spse-card");
  });

  it.each([
    ["Maintain contact with Ishida Nao for the RA allocation", undefined],
    ["Follow up with Prof. Hale", undefined],
    ["Add contact: Yifan Xu", undefined],
    ["Prof. HALE Ruo", "Prof. HALE Ruo"],
    ["末吉 寛人", "末吉 寛人"],
    ["Hollin Institute for Advanced Study", "Hollin Institute for Advanced Study"],
  ])("plausibleContactLabel(%s)", (value, expected) => {
    expect(plausibleContactLabel(value)).toBe(expected);
  });

  it("drops affiliation proposals that resolve to the user's own email", async () => {
    const db = makeEmailWorkDb({
      email_connectors: [{ user_id: "user-1", provider: "gmail", from_email: "linwen@gmail.com", auth_method: "oauth", status: "connected" }]
    });
    const mutations = await buildEmailWorkMutations("user-1", baseMessage("Lin Qi Mo <linwen@gmail.com>") as never, "batch-1", {
      packetTitle: "Self affiliation",
      summary: "",
      reason: "Hallucinated.",
      existingMatches: [],
      proposals: [
        {
          kind: "affiliation",
          title: "Lin at Hollin",
          reason: "Hallucinated.",
          evidence: [],
          affiliation: { title: "Research Assistant" },
          relationship: { email: "linwen@gmail.com" }
        }
      ]
    } as never, db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_affiliation")).toHaveLength(0);
  });
});

function summaryOnlyProposal() {
  return {
    emailWorkspaceProposal: {
      packetTitle: "RA project on China",
      summary: "This email matters after reading.",
      reason: "It mentions durable work.",
      confidence: 0.9,
      existingMatches: [],
      proposals: []
    }
  };
}

async function createError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected promise to reject.");
}

type EmailWorkRows = {
  workspace_tasks: Array<Record<string, unknown>>;
  workspace_calendar_items: Array<Record<string, unknown>>;
  calendar_connectors: Array<Record<string, unknown>>;
  manager_proactive_settings: Array<Record<string, unknown>>;
  email_work_analysis_attempts: Array<Record<string, unknown>>;
  work_suggestion_settings: Array<Record<string, unknown>>;
  work_suggestion_rules: Array<Record<string, unknown>>;
  work_suggestion_assessments: Array<Record<string, unknown>>;
  email_labels: Array<Record<string, unknown>>;
  email_message_labels: Array<Record<string, unknown>>;
  email_messages: Array<Record<string, unknown>>;
  email_connectors: Array<Record<string, unknown>>;
  workspace_proposal_batches: Array<Record<string, unknown>>;
  pending_workspace_mutations: Array<Record<string, unknown>>;
  workspace_contacts: Array<Record<string, unknown>>;
  workspace_contact_identities: Array<Record<string, unknown>>;
  workspace_relationship_tags: Array<Record<string, unknown>>;
  workspace_contact_tag_memberships: Array<Record<string, unknown>>;
  email_message_participants: Array<Record<string, unknown>>;
  workspace_proposal_field_evidence: Array<Record<string, unknown>>;
  workspace_proposal_dependencies: Array<Record<string, unknown>>;
  workspace_proposal_match_candidates: Array<Record<string, unknown>>;
  workspace_proposal_lineage: Array<Record<string, unknown>>;
  workspace_proposal_sources: Array<Record<string, unknown>>;
};

function makeEmailWorkDb(overrides: Partial<EmailWorkRows> = {}) {
  const rows: EmailWorkRows = {
    workspace_tasks: [], workspace_calendar_items: [], calendar_connectors: [], manager_proactive_settings: [], email_work_analysis_attempts: [],
    work_suggestion_settings: [], work_suggestion_rules: [], work_suggestion_assessments: [], email_labels: [], email_message_labels: [],
    email_messages: [{
      id: "message-1",
      user_id: "user-1",
      provider: "gmail",
      route_key: "main",
      sender: "Daichi Morita <morita.daichi@gmail.com>",
      recipients: ["wen@example.com"],
      cc: [],
      bcc: [],
      subject: "Re: RA in projects on China",
      text_body: "Please fill the exist column before the match-level comparison.",
      html_body: null,
      message_id: "<message-1@example.com>",
      references_header: [],
      in_reply_to: null,
      attachment_summaries: [],
      verification_matched: true,
      triage_priority: "high",
      triage_summary: "Ongoing RA project on China with collaborators and verification work.",
      triage_reason: "Recurring research collaboration.",
      card_preview: "Fill the exist column.",
      dkim_domain: "gmail.com",
      list_id: null,
      received_at: "2026-07-10T00:00:00.000Z"
    }],
    workspace_proposal_batches: [],
    email_connectors: [{ user_id: "user-1", provider: "gmail", from_email: "wen@example.com", auth_method: "oauth", status: "configured" }],
    pending_workspace_mutations: [],
    workspace_contacts: [],
    workspace_contact_identities: [],
    workspace_relationship_tags: [],
    workspace_contact_tag_memberships: [],
    email_message_participants: [],
    workspace_proposal_field_evidence: [],
    workspace_proposal_dependencies: [],
    workspace_proposal_match_candidates: [],
    workspace_proposal_lineage: [],
    workspace_proposal_sources: [],
    ...overrides
  };

  return {
    rows,
    rpc: vi.fn(async (name: string = "", args: Record<string, unknown> = {}) => {
      if(name==="om_store_suggestion_mutations"){
        for(const m of args.p_mutations as Array<Record<string,unknown>>) {
          const payload=m as Record<string,unknown>;
          const row={id:m.id,user_id:args.p_user_id,proposal_batch_id:m.proposalBatchId,kind:m.kind,payload,selected:m.selected??true,sequence_no:m.sequenceNo??0};
          const existing=rows.pending_workspace_mutations.findIndex(r=>r.id===m.id);
          if(existing>=0)rows.pending_workspace_mutations[existing]={...rows.pending_workspace_mutations[existing],...row};
          else rows.pending_workspace_mutations.push(row);
        }
        return {data:{stored:true},error:null};
      }
      return {data:"reserved",error:null};
    }),
    from: (table: keyof EmailWorkRows) => new FakeQuery(rows, table)
  };
}

class FakeQuery {
  private filters: Array<(row: Record<string, unknown>) => boolean> = [];
  private mode: "array" | "single" | "maybeSingle" = "array";
  private operation: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private insertRows: Array<Record<string, unknown>> = [];
  private patch: Record<string, unknown> = {};

  constructor(
    private readonly rows: EmailWorkRows,
    private readonly table: keyof EmailWorkRows
  ) {}

  select() {
    return this;
  }

  eq(key: string, value: unknown) {
    this.filters.push((row) => row[key] === value);
    return this;
  }

  in(key: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[key]));
    return this;
  }

  order() {
    return this;
  }

  limit() {
    return this;
  }

  gte() {
    return this;
  }

  lte() {
    return this;
  }

  lt() {
    return this;
  }

  single() {
    this.mode = "single";
    return this;
  }

  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }

  insert(value: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.operation = "insert";
    this.insertRows = Array.isArray(value) ? value : [value];
    return this;
  }

  update(value: Record<string, unknown>) {
    this.operation = "update";
    this.patch = value;
    return this;
  }

  delete() {
    this.operation = "delete";
    return this;
  }

  upsert(value: Array<Record<string, unknown>> | Record<string, unknown>, _options?: unknown) {
    this.operation = "upsert";
    this.insertRows = Array.isArray(value) ? value : [value];
    return this;
  }

  then<TResult1 = { data: unknown; error: null }, TResult2 = never>(
    onFulfilled?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ) {
    return Promise.resolve(this.execute()).then(onFulfilled, onRejected);
  }

  private execute() {
    if (this.operation === "insert") {
      const inserted = this.insertRows.map((row, index) => ({
        id: row.id ?? `${String(this.table)}-${this.rows[this.table].length + index + 1}`,
        created_at: row.created_at ?? "2026-07-10T00:00:00.000Z",
        ...row
      }));
      this.rows[this.table].push(...inserted);
      return this.wrap(inserted);
    }

    if (this.operation === "update") {
      const matched = this.rows[this.table].filter((row) => this.filters.every((filter) => filter(row)));
      for (const row of matched) {
        Object.assign(row, this.patch);
      }
      return { data: null, error: null };
    }

    if (this.operation === "upsert") {
      for (const row of this.insertRows) {
        const existing = this.rows[this.table].find((candidate) => candidate.id === row.id);
        if (existing) {
          Object.assign(existing, row);
        } else {
          this.rows[this.table].push({
            created_at: row.created_at ?? "2026-07-10T00:00:00.000Z",
            updated_at: row.updated_at ?? "2026-07-10T00:00:00.000Z",
            ...row
          });
        }
      }
      return { data: null, error: null };
    }

    if (this.operation === "delete") {
      const retained = this.rows[this.table].filter((row) => !this.filters.every((filter) => filter(row)));
      this.rows[this.table].splice(0, this.rows[this.table].length, ...retained);
      return { data: null, error: null };
    }

    return this.wrap(this.rows[this.table].filter((row) => this.filters.every((filter) => filter(row))));
  }

  private wrap(rows: Array<Record<string, unknown>>) {
    if (this.mode === "single") {
      return { data: rows[0] ?? null, error: null };
    }
    if (this.mode === "maybeSingle") {
      return { data: rows[0] ?? null, error: null };
    }
    return { data: rows, error: null };
  }
}

describe("scheduleEmailWorkExtractionKick", () => {
  beforeEach(() => {
    mocks.afterCallbacks.length = 0;
  });

  it("registers an after() callback for the messageId", () => {
    scheduleEmailWorkExtractionKick("message-42");
    expect(mocks.afterCallbacks).toHaveLength(1);
  });

  it("logs but does not throw when the kick fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    scheduleEmailWorkExtractionKick("message-bad");
    expect(mocks.afterCallbacks).toHaveLength(1);

    await mocks.afterCallbacks[0]();

    expect(consoleSpy).toHaveBeenCalledWith(
      "[email-work] extraction kick failed",
      expect.objectContaining({ messageId: "message-bad" })
    );
    consoleSpy.mockRestore();
  });
});

describe("buildEmailWorkMutations task confidence floor", () => {
  function taskMessage() {
    return {
      id: "message-task-floor",
      user_id: "user-1",
      provider: "gmail",
      route_key: "main",
      sender: "Venue <booking@example.com>",
      recipients: ["wen@example.com"],
      cc: [],
      bcc: [],
      subject: "Venue contract",
      text_body: "Please send the signed contract by Friday.",
      html_body: null,
      message_id: "<venue@example.com>",
      references_header: [],
      in_reply_to: null,
      attachment_summaries: [],
      verification_matched: true,
      triage_priority: "high",
      triage_summary: "Venue needs the contract.",
      triage_reason: "Durable work.",
      card_preview: "",
      dkim_domain: "example.com",
      list_id: null,
      received_at: "2026-09-04T00:00:00.000Z"
    } as never;
  }

  function taskPacket(confidence: number, extras: Record<string, unknown> = {}) {
    return {
      packetTitle: "Venue follow-up",
      summary: "",
      reason: "Follow-up.",
      existingMatches: [],
      proposals: [
        {
          kind: "task",
          title: "Send the signed contract",
          reason: "The venue asked for it.",
          confidence,
          ...extras
        }
      ]
    } as never;
  }

  it("drops standalone Task proposals even with high confidence and cited evidence", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", taskMessage(), "batch-1", taskPacket(0.8, { evidence: ["Venue: send the contract by Friday."] }), db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_task")).toHaveLength(0);
  });

  it("drops task proposals below the confidence floor", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", taskMessage(), "batch-1", taskPacket(0.4), db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_task")).toHaveLength(0);
  });

  it("drops low-evidence task proposals without a due date or evidence", async () => {
    const db = makeEmailWorkDb();
    const mutations = await buildEmailWorkMutations("user-1", taskMessage(), "batch-1", taskPacket(0.7), db as never);
    expect(mutations.filter((mutation) => mutation.kind === "create_task")).toHaveLength(0);
  });

  it("does not create standalone Tasks from due dates or evidence", async () => {
    const db = makeEmailWorkDb();
    const withDue = await buildEmailWorkMutations("user-1", taskMessage(), "batch-1", taskPacket(0.7, { task: { title: "Send the signed contract", dueAt: "2026-09-05T00:00:00.000Z" } }), db as never);
    expect(withDue.filter((mutation) => mutation.kind === "create_task")).toHaveLength(0);
    const withEvidence = await buildEmailWorkMutations("user-1", taskMessage(), "batch-1", taskPacket(0.7, { evidence: ["Venue: send the contract by Friday."] }), db as never);
    expect(withEvidence.filter((mutation) => mutation.kind === "create_task")).toHaveLength(0);
  });
});

 it("uses the tenant-scoped atomic lane instead of draining historic extraction work", async () => {
   const rpc = vi.fn().mockResolvedValue({data: [], error: null});
   expect(await processEmailWorkExtractionJobs(1, {rpc} as never, {kind: "suggestion_reassessment", userId: "user-1"})).toEqual([]);
   expect(rpc).toHaveBeenCalledExactlyOnceWith("om_claim_work_suggestion_jobs", {
     p_user_id: "user-1", p_limit: 1, p_lease_seconds: expect.any(Number)
   });
 });
