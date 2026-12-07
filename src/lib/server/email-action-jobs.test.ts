vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectAgentRuntime } from "@/lib/agent-runtime";
import { generateDraftForEmailMessage } from "./email-drafts";
import { createEmailWorkReviewPacket } from "./email-work-store";
import { ensureOpenClawUserBinding } from "./openclaw-bindings";
import { getWorkspaceForUser } from "./workspace-store";
import { upsertWorkspaceObjectSourceRef } from "./workspace-mutation-store";
import {
  dispatchEmailActionJobs,
  listEmailActionJobStates,
  processEmailActionJobs
} from "./email-action-jobs";

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: vi.fn()
}));

vi.mock("./email-drafts", () => ({
  generateDraftForEmailMessage: vi.fn()
}));

vi.mock("./email-work-store", () => ({
  createEmailWorkReviewPacket: vi.fn()
}));

vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: vi.fn()
}));

vi.mock("./workspace-store", () => ({
  getWorkspaceForUser: vi.fn()
}));

vi.mock("./workspace-mutation-store", () => ({
  upsertWorkspaceObjectSourceRef: vi.fn()
}));

type EmailActionRows = {
  email_messages: Array<Record<string, unknown>>;
  email_action_jobs: Array<Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  workspace_object_source_refs: Array<Record<string, unknown>>;
};

function makeDb(overrides: Partial<EmailActionRows> = {}) {
  const rows: EmailActionRows = {
    email_messages: [{
      id: "message-1",
      user_id: "user-1",
      subject: "Re: RA in projects on China",
      sender: "Daichi Morita <morita.daichi@gmail.com>",
      received_at: "2026-07-10T00:00:00.000Z",
      text_body: "Please fill the exist column before the match-level comparison.",
      card_preview: "Fill the exist column.",
      work_queue_status: "active"
    }],
    email_action_jobs: [],
    notes: [],
    workspace_object_source_refs: [],
    ...overrides
  };

  return {
    rows,
    from: (table: keyof EmailActionRows) => new FakeQuery(rows, table)
  };
}

class FakeQuery {
  private filters: Array<(row: Record<string, unknown>) => boolean> = [];
  private mode: "array" | "single" | "maybeSingle" = "array";
  private operation: "select" | "insert" | "update" = "select";
  private insertRows: Array<Record<string, unknown>> = [];
  private patch: Record<string, unknown> = {};
  private sort: { key: string; ascending: boolean } | null = null;
  private limitValue: number | null = null;

  constructor(
    private readonly rows: EmailActionRows,
    private readonly table: keyof EmailActionRows
  ) {}

  select() {
    return this;
  }

  eq(key: string, value: unknown) {
    this.filters.push((row) => row[key] === value);
    return this;
  }

  lte(key:string,value:string){this.filters.push(row=>row[key]===undefined||String(row[key])<=value);return this;}

  in(key: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[key]));
    return this;
  }

  order(key: string, options?: { ascending?: boolean }) {
    this.sort = { key, ascending: options?.ascending !== false };
    return this;
  }

  limit(value: number) {
    this.limitValue = value;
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
        created_at: row.created_at ?? "2026-07-19T00:00:00.000Z",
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
      return this.wrap(matched);
    }

    let matched = this.rows[this.table].filter((row) => this.filters.every((filter) => filter(row)));
    if (this.sort) {
      const { key, ascending } = this.sort;
      matched = [...matched].sort((a, b) => {
        const left = String(a[key] ?? "");
        const right = String(b[key] ?? "");
        return ascending ? left.localeCompare(right) : right.localeCompare(left);
      });
    }
    if (this.limitValue !== null) {
      matched = matched.slice(0, this.limitValue);
    }
    return this.wrap(matched);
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

function queuedJobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    user_id: "user-1",
    message_id: "message-1",
    action_type: "reply",
    status: "queued",
    instructions: null,
    draft_id: null,
    review_batch_id: null,
    note_id: null,
    error: null,
    created_at: "2026-07-19T00:00:00.000Z",
    updated_at: "2026-07-19T00:00:00.000Z",
    ...overrides
  };
}

describe("dispatchEmailActionJobs", () => {
  it("settles abandoned running jobs without replaying their uncertain inference", async () => {
    const old = queuedJobRow({ status: "running", updated_at: "2026-01-01T00:00:00Z" });
    const current = queuedJobRow({ id: "current", status: "running", updated_at: new Date().toISOString() });
    const db = makeDb({ email_action_jobs: [old, current] });
    await processEmailActionJobs(5, db as never);
    expect(old.status).toBe("failed");
    expect(old.error).toMatch(/interrupt/i);
    expect(current.status).toBe("running");
    expect(generateDraftForEmailMessage).not.toHaveBeenCalled();
  });
  it("inserts one job per message and action", async () => {
    const db = makeDb();

    const { jobs } = await dispatchEmailActionJobs("user-1", {
      messageIds: ["message-1"],
      actions: ["reply", "research"],
      instructions: "Keep it short."
    }, db as never);

    expect(jobs).toHaveLength(2);
    expect(db.rows.email_action_jobs).toHaveLength(2);
    expect(db.rows.email_action_jobs.map((row) => row.action_type)).toEqual(["reply", "research"]);
    expect(db.rows.email_action_jobs.every((row) => row.status === "queued")).toBe(true);
    expect(db.rows.email_action_jobs.every((row) => row.instructions === "Keep it short.")).toBe(true);
    expect(jobs[0]).toMatchObject({ messageId: "message-1", actionType: "reply", status: "queued" });
  });

  it("rejects messages that are not in the work queue", async () => {
    const db = makeDb({
      email_messages: [{
        id: "message-1",
        user_id: "user-1",
        subject: "Not queued",
        work_queue_status: null
      }]
    });

    await expect(dispatchEmailActionJobs("user-1", {
      messageIds: ["message-1"],
      actions: ["reply"]
    }, db as never)).rejects.toThrow("Some messages are not in the work queue.");
    expect(db.rows.email_action_jobs).toHaveLength(0);
  });
});

describe("processEmailActionJobs", () => {
  beforeEach(() => {
    vi.mocked(selectAgentRuntime).mockReset();
    vi.mocked(generateDraftForEmailMessage).mockReset();
    vi.mocked(createEmailWorkReviewPacket).mockReset();
    vi.mocked(ensureOpenClawUserBinding).mockReset().mockResolvedValue(null as never);
    vi.mocked(getWorkspaceForUser).mockReset().mockResolvedValue({ localePreference: "en" } as never);
    vi.mocked(upsertWorkspaceObjectSourceRef).mockReset().mockResolvedValue(undefined as never);
  });

  it("does not let an interrupted worker overwrite recovery with a late completion", async () => {
    vi.useFakeTimers();
    try {
      let finish!: (draft: never) => void;
      vi.mocked(generateDraftForEmailMessage).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      const job = queuedJobRow(), db = makeDb({ email_action_jobs: [job] });
      const processing = processEmailActionJobs(5, db as never);
      await vi.waitFor(() => expect(finish).toBeDefined());
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await processEmailActionJobs(5, db as never);
      expect(job.status).toBe("failed");
      finish({ id: "late-draft" } as never);
      expect((await processing).results[0].ok).toBe(false);
      expect(job.status).toBe("failed");
      expect(job.draft_id).toBeNull();
      expect(generateDraftForEmailMessage).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("runs a reply job through generateDraftForEmailMessage and stores the draft id", async () => {
    const db = makeDb({
      email_action_jobs: [queuedJobRow({ instructions: "Acknowledge and ask for the timeline." })]
    });
    vi.mocked(generateDraftForEmailMessage).mockResolvedValue({ id: "draft-1" } as never);

    const result = await processEmailActionJobs(5, db as never);

    expect(result).toMatchObject({ processed: 1, results: [{ jobId: "job-1", ok: true }] });
    expect(generateDraftForEmailMessage).toHaveBeenCalledWith("user-1", "message-1", "Acknowledge and ask for the timeline.");
    expect(db.rows.email_action_jobs[0]).toMatchObject({ status: "succeeded", draft_id: "draft-1", error: null });
  });

  it("runs a contacts job through createEmailWorkReviewPacket and stores the review batch id", async () => {
    const db = makeDb({
      email_action_jobs: [queuedJobRow({ action_type: "contacts" })]
    });
    vi.mocked(createEmailWorkReviewPacket).mockResolvedValue({ id: "batch-1" } as never);

    const result = await processEmailActionJobs(5, db as never);

    expect(result.processed).toBe(1);
    expect(createEmailWorkReviewPacket).toHaveBeenCalledWith("user-1", "message-1", db);
    expect(db.rows.email_action_jobs[0]).toMatchObject({ status: "succeeded", review_batch_id: "batch-1" });
  });

  it("runs a research job through the email_research agent mode, inserts a visible note, and links the source", async () => {
    const runtimeRun = vi.fn().mockResolvedValue({ reply: "## Findings\nThe project needs the exist column filled." });
    vi.mocked(selectAgentRuntime).mockReturnValue({ run: runtimeRun } as never);
    const db = makeDb({
      email_action_jobs: [queuedJobRow({ action_type: "research", instructions: "What does this project need?" })]
    });

    const result = await processEmailActionJobs(5, db as never);

    expect(result.processed).toBe(1);
    expect(runtimeRun).toHaveBeenCalledTimes(1);
    const [payload, context] = runtimeRun.mock.calls[0];
    expect(payload.mode).toBe("email_research");
    expect(payload.researchEmail).toEqual({
      subject: "Re: RA in projects on China",
      from: "Daichi Morita <morita.daichi@gmail.com>",
      date: "2026-07-10T00:00:00.000Z",
      excerpt: "Please fill the exist column before the match-level comparison.",
      question: "What does this project need?"
    });
    expect(context).toMatchObject({ userId: "user-1" });

    expect(db.rows.notes).toHaveLength(1);
    expect(db.rows.notes[0]).toMatchObject({
      user_id: "user-1",
      folder_path: "Research",
      note_type: "research",
      trust_state: "working",
      created_by: "agent",
      title: "Research: Re: RA in projects on China",
      body_md: "## Findings\nThe project needs the exist column filled."
    });

    const noteId = db.rows.notes[0].id;
    expect(upsertWorkspaceObjectSourceRef).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ objectType: "note", objectId: noteId }),
      { emailMessageId: "message-1", relation: "origin" },
      db
    );
    expect(db.rows.email_action_jobs[0]).toMatchObject({ status: "succeeded", note_id: noteId });
  });

  it("backs off blocked model jobs without replaying uncertain outcomes",async()=>{
    const db=makeDb({email_action_jobs:[queuedJobRow()]});
    vi.mocked(generateDraftForEmailMessage).mockRejectedValue(new Error("LLM_BLOCKED: no_compatible_model"));
    await processEmailActionJobs(5,db as never);
    expect(db.rows.email_action_jobs[0]).toMatchObject({status:"queued",error:"LLM_BLOCKED: no_compatible_model"});
    await processEmailActionJobs(5,db as never);
    expect(generateDraftForEmailMessage).toHaveBeenCalledTimes(1);
    db.rows.email_action_jobs[0].run_after="2020-01-01";
    vi.mocked(generateDraftForEmailMessage).mockRejectedValue(new Error("LLM_UNCERTAIN: unreachable"));
    await processEmailActionJobs(5,db as never);
    expect(db.rows.email_action_jobs[0].status).toBe("failed");
  });

  it("allows only one claimant to execute a queued job",async()=>{
    const db=makeDb({email_action_jobs:[queuedJobRow()]});
    vi.mocked(generateDraftForEmailMessage).mockResolvedValue({id:"draft"} as never);
    await Promise.all([processEmailActionJobs(5,db as never),processEmailActionJobs(5,db as never)]);
    expect(generateDraftForEmailMessage).toHaveBeenCalledTimes(1);
  });

  it("marks the job failed with the error when the runtime throws", async () => {
    const runtimeRun = vi.fn().mockRejectedValue(new Error("Gateway timeout"));
    vi.mocked(selectAgentRuntime).mockReturnValue({ run: runtimeRun } as never);
    const db = makeDb({
      email_action_jobs: [queuedJobRow({ action_type: "research" })]
    });

    const result = await processEmailActionJobs(5, db as never);

    expect(result).toMatchObject({ processed: 1, results: [{ jobId: "job-1", ok: false, error: "Gateway timeout" }] });
    expect(db.rows.email_action_jobs[0]).toMatchObject({ status: "failed", error: "Gateway timeout" });
    expect(db.rows.notes).toHaveLength(0);
    expect(upsertWorkspaceObjectSourceRef).not.toHaveBeenCalled();
  });
});

describe("listEmailActionJobStates", () => {
  it("returns the latest job per message and action", async () => {
    const db = makeDb({
      email_action_jobs: [
        queuedJobRow({ id: "job-old", status: "failed", created_at: "2026-07-19T00:00:00.000Z" }),
        queuedJobRow({ id: "job-new", status: "succeeded", draft_id: "draft-1", created_at: "2026-07-19T01:00:00.000Z" }),
        queuedJobRow({ id: "job-research", action_type: "research", status: "running", created_at: "2026-07-19T00:30:00.000Z" })
      ]
    });

    const jobs = await listEmailActionJobStates("user-1", ["message-1"], db as never);

    expect(jobs.map((job) => job.id).sort()).toEqual(["job-new", "job-research"]);
    expect(jobs.find((job) => job.actionType === "reply")).toMatchObject({ id: "job-new", status: "succeeded", draftId: "draft-1" });
  });

  it("returns active jobs when no message ids are given", async () => {
    const db = makeDb({
      email_action_jobs: [
        queuedJobRow({ id: "job-queued", status: "queued" }),
        queuedJobRow({ id: "job-running", status: "running", created_at: "2026-07-19T01:00:00.000Z" }),
        queuedJobRow({ id: "job-done", status: "succeeded", created_at: "2026-07-19T02:00:00.000Z" })
      ]
    });

    const jobs = await listEmailActionJobStates("user-1", undefined, db as never);

    expect(jobs.map((job) => job.id)).toEqual(["job-queued", "job-running"]);
  });
});
