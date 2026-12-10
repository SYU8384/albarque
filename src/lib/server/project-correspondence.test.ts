import { afterEach, describe, expect, it, vi } from "vitest";
import { foldLinkedConversationReplies, getProjectCorrespondence, linkedReplyFoldState, readProjectRecap, saveCorrespondenceProject, searchProjectEmail } from "./project-correspondence";

const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  model: vi.fn(),
  ai: vi.fn(),
}));
vi.mock("./ai-capabilities", () => ({ getAiCapabilities: mocks.ai }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: mocks.db }));
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: mocks.model }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: vi.fn() }));

function source(id: string, account = "mailbox", thread = "paper", date = "2026-11-20T04:16:00Z") {
  return { id, account_key: account, thread_key: thread, received_at: date, source_version: "v1",
    sender: "Hale", subject: "Research", text_body: "Paper revision notes", recipients: [], direction: "incoming" };
}

function candidate(id: string, seed = false) {
  return { ...source(id), seed, related: false, participant: true, matched: ["paper"] };
}

function attachments() {
  return { select: () => ({ eq: () => ({ in: () => ({ order: () => ({ order: () => ({ data: [], error: null }) }) }) }) }) };
}

afterEach(() => vi.resetAllMocks());

describe("project conflict reply evidence", () => {
  const venue = {...source("room","account","venue"), direction:"incoming" as const};
  const speaker = {...source("speaker","account","speaker"), direction:"incoming" as const};
  const result = {milestones:[], handoff:{conflictReplyTo:"room",state:"your_turn",status:"Room and speaker dates conflict.",nextStep:"Ask the venue to move the booking.",sourceIds:["speaker","room"]}};
  const ids = new Set(["room","speaker"]);
  it("offers a reply in the cited venue conversation", () => {
    expect(readProjectRecap(result,ids,[speaker,venue])?.handoff?.conflictReply).toEqual({messageId:"room",sender:venue.sender});
  });
  it("requires an incoming, cited target and two distinct conversations", () => {
    for (const sources of [[speaker,{...venue,direction:"outgoing" as const}],[speaker,{...venue,thread_key:speaker.thread_key}]]) {
      expect(readProjectRecap(result,ids,sources)).toBeNull();
    }
    expect(readProjectRecap({...result,handoff:{...result.handoff,conflictReplyTo:"unrelated"}},ids,[speaker,venue])).toBeNull();
  });
});

describe("project email discovery", () => {
  const input = { query: "Transit equity paper revisions", seeds: ["example"], since: null, offset: 30, locale: "en" as const };

  it("uses message bodies to screen subsequent pages and keeps user-selected examples", async () => {
    const rows = [candidate("example", true), candidate("unrelated"), candidate("relevant")];
    const rpc = vi.fn(() => ({ data: rows, error: null }));
    mocks.db.mockReturnValue({ rpc, from: attachments });
    mocks.model.mockResolvedValue({ reply: JSON.stringify({ matches: [{ id: "relevant", evidence: "Paper revision notes" }] }) });

    const result = await searchProjectEmail("owner", input);

    expect(result.matches.map(row => row.id)).toEqual(["example", "relevant"]);
    expect(result.matches[1].relevanceEvidence).toBe("Paper revision notes");
    expect(rpc).toHaveBeenCalledWith("om_review_project_email_candidates", expect.objectContaining({ p_user: "owner", p_offset: 30 }));
    expect(mocks.model).toHaveBeenCalledWith("owner", expect.anything(), expect.objectContaining({
      disableTools: true, backgroundPrompt: expect.stringContaining("Paper revision notes")
    }));
  });

  it("rejects unknown model results instead of showing unscreened matches", async () => {
    const rows = [candidate("unrelated")];
    mocks.db.mockReturnValue({ rpc: () => ({ data: rows, error: null }), from: attachments });
    mocks.model.mockResolvedValue({ reply: JSON.stringify({ matches: [{ id: "unknown", evidence: "Research" }] }) });

    await expect(searchProjectEmail("owner", input)).rejects.toMatchObject({ status: 503 });
  });

  it("rejects model quotes that are absent from the matching email", async () => {
    const rows = [candidate("unrelated")];
    mocks.db.mockReturnValue({ rpc: () => ({ data: rows, error: null }), from: attachments });
    mocks.model.mockResolvedValue({ reply: JSON.stringify({ matches: [{ id: "unrelated", evidence: "Invented table correction" }] }) });
    await expect(searchProjectEmail("owner", input)).rejects.toMatchObject({ status: 503 });
  });

  it("does not screen the recent-email picker for selecting examples", async () => {
    mocks.db.mockReturnValue({ rpc: () => ({ data: [candidate("pick-me")], error: null }) });
    const result = await searchProjectEmail("owner", { ...input, locale: undefined });
    expect(result.matches.map(row => row.id)).toEqual(["pick-me"]);
    expect(mocks.model).not.toHaveBeenCalled();
  });
});

describe("project timeline conversation mail", () => {
  const anchor = source("approved");

  function database(status: string) {
    const live = [
      source("later", "mailbox", "paper", "2026-11-20T08:15:00Z"),
      source("other-account", "different", "paper", "2026-11-20T09:10:00Z"),
      source("older", "mailbox", "paper", "2026-11-20T01:12:00Z"),
      source("other-thread", "mailbox", "other", "2026-11-20T09:10:00Z"),
    ];
    const query = {
      select: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: live.map(body => ({ body })), error: null })
    };
    const rpc = vi.fn((name: string) => name === "om_updates_email_rows" ? query : { data: [anchor], error: null });
    const project = { status, correspondence: {
      messages: [{ id: anchor.id, version: "v1", summary: "Approved summary" }], milestones: [], handoff: null
    } };
    const from = (table: string) => table === "workspace_plans"
      ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => ({ data: project, error: null }) }) }) }) }
      : attachments();
    mocks.db.mockReturnValue({ rpc, from });
    return rpc;
  }

  it("displays only newer mail in the same account and established conversation", async () => {
    const rpc = database("active");
    const history = await getProjectCorrespondence("owner", "paper", true);

    expect(history?.emails.map(email => [email.id, email.fromLinkedConversation])).toEqual([
      ["approved", undefined], ["later", true]
    ]);
    expect(rpc).toHaveBeenCalledWith("om_updates_email_rows", expect.objectContaining({
      p_user: "owner", p_automatic: true, p_threads: [{ accountKey: "mailbox", threadKey: "paper" }]
    }));
    expect(mocks.model).not.toHaveBeenCalled();
  });

  it("summarizes new conversation mail automatically in the reader's language and reuses the summary", async () => {
    database("active");
    mocks.ai.mockResolvedValue({ available: true });
    mocks.model.mockResolvedValue({ reply: JSON.stringify({ summaries: [{ id: "later", summary: "Hale sent paper revision notes." }] }) });

    const first = await getProjectCorrespondence("summary-owner", "paper", true, { summarizeLive: true, locale: "en" });
    const second = await getProjectCorrespondence("summary-owner", "paper", true, { summarizeLive: true, locale: "en" });

    expect(first?.emails.find(email => email.id === "later")?.summary).toBe("Hale sent paper revision notes.");
    expect(second?.emails.find(email => email.id === "later")?.summary).toBe("Hale sent paper revision notes.");
    expect(first?.emails.find(email => email.id === "approved")?.summary).toBe("Approved summary");
    expect(mocks.model).toHaveBeenCalledTimes(1);
    expect(mocks.model).toHaveBeenCalledWith("summary-owner", expect.objectContaining({ locale: "en" }), expect.objectContaining({
      disableTools: true, backgroundPrompt: expect.stringContaining("Write in English.")
    }));
    expect(mocks.model.mock.calls[0][2].backgroundPrompt).not.toContain("the language of each email");
  });

  it("summarizes again when the reader's language changes", async () => {
    database("active");
    mocks.ai.mockResolvedValue({ available: true });
    mocks.model.mockResolvedValue({ reply: JSON.stringify({ summaries: [{ id: "later", summary: "Hale sent notes." }] }) });
    await getProjectCorrespondence("language-owner", "paper", true, { summarizeLive: true, locale: "en" });
    await getProjectCorrespondence("language-owner", "paper", true, { summarizeLive: true, locale: "ja" });
    expect(mocks.model).toHaveBeenCalledTimes(2);
    expect(mocks.model.mock.calls[1][2].backgroundPrompt).toContain("Write in Japanese.");
  });

  it("keeps the plain excerpt when AI is unavailable or the summary fails, retrying after a delay", async () => {
    database("active");
    mocks.ai.mockResolvedValueOnce({ available: false });
    const unavailable = await getProjectCorrespondence("plain-owner", "paper", true, { summarizeLive: true });
    expect(unavailable?.emails.find(email => email.id === "later")?.summary).toBe("Paper revision notes");
    expect(mocks.model).not.toHaveBeenCalled();

    mocks.ai.mockResolvedValue({ available: true });
    mocks.model.mockResolvedValue({ reply: "not json" });
    const failed = await getProjectCorrespondence("failed-owner", "paper", true, { summarizeLive: true });
    expect(failed?.emails.find(email => email.id === "later")?.summary).toBe("Paper revision notes");
    await getProjectCorrespondence("failed-owner", "paper", true, { summarizeLive: true });
    expect(mocks.model).toHaveBeenCalledTimes(1);
  });

  it("shows a new reply's excerpt at once and hands its summary to the caller to finish", async () => {
    database("active");
    mocks.ai.mockResolvedValue({ available: true });
    let reply!: (value: unknown) => void;
    mocks.model.mockReturnValue(new Promise(resolve => { reply = resolve; }));
    const deferred: Promise<void>[] = [];

    const first = await getProjectCorrespondence("deferred-owner", "paper", true, { summarizeLive: true, locale: "en", deferSummaries: work => { deferred.push(work); } });
    expect(first?.emails.find(email => email.id === "later")?.summary).toBe("Paper revision notes");
    expect(deferred).toHaveLength(1);

    await vi.waitFor(() => expect(mocks.model).toHaveBeenCalledOnce());
    reply({ reply: JSON.stringify({ summaries: [{ id: "later", summary: "Hale sent paper revision notes." }] }) });
    await deferred[0];
    const second = await getProjectCorrespondence("deferred-owner", "paper", true, { summarizeLive: true, locale: "en", deferSummaries: work => { deferred.push(work); } });
    expect(second?.emails.find(email => email.id === "later")?.summary).toBe("Hale sent paper revision notes.");
    expect(deferred).toHaveLength(1);
  });

  it("leaves archived project history and callers that request the saved snapshot alone", async () => {
    for (const [status, includeLive] of [["archived", true], ["active", false]] as const) {
      const rpc = database(status);
      expect((await getProjectCorrespondence("owner", "paper", includeLive))?.emails.map(email => email.id)).toEqual(["approved"]);
      expect(rpc).not.toHaveBeenCalledWith("om_updates_email_rows", expect.anything());
    }
  });
});

describe("folding linked conversation replies into the saved project", () => {
  const anchor = source("approved");
  const reply = { ...source("reply", "mailbox", "paper", "2026-11-21T04:48:00Z"), direction: "outgoing", sender: "Wen", text_body: "附录保留原文" };

  function database(options: { live?: typeof reply[]; save?: string; context?: unknown } = {}) {
    const live = options.live ?? [reply];
    const pool = [anchor, ...live];
    const query = {
      select: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: live.map(body => ({ body })), error: null })
    };
    const rpc = vi.fn((name: string, args: { p_ids?: string[] }) => name === "om_updates_email_rows" ? query
      : name === "om_save_project_correspondence" ? { data: options.save ?? "saved", error: null }
      : { data: pool.filter(row => args.p_ids?.includes(row.id)), error: null });
    const project = { status: "active", summary: "Transit equity papers", updated_at: "2026-11-20T00:00:00Z", project_context: options.context ?? null, correspondence: {
      messages: [{ id: anchor.id, version: "v1", accountRevision: null, summary: "Approved summary" }], milestones: [],
      handoff: { state: "needs_review", status: "Old status", nextStep: null, sourceIds: ["approved"] }
    } };
    const from = (table: string) => table === "workspace_plans"
      ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => ({ data: project, error: null }) }) }) }) }
      : attachments();
    mocks.db.mockReturnValue({ rpc, from });
    return rpc;
  }

  function modelReplies() {
    mocks.model
      .mockResolvedValueOnce({ reply: JSON.stringify({ summaries: [{ id: "reply", summary: "Lin kept the original appendix text and sent revisions." }] }) })
      .mockResolvedValueOnce({ reply: JSON.stringify({
        milestones: [{ title: "Revised papers sent", summary: "Lin sent the revised English version.", sourceId: "reply" }],
        handoff: { state: "waiting", status: "Waiting for Hale to confirm the revisions.", nextStep: "Wait for Hale's confirmation.", sourceIds: ["reply"] }
      }) });
  }

  it("stores the new reply with a localized summary and rebuilds milestones and status", async () => {
    const rpc = database();
    modelReplies();

    await expect(foldLinkedConversationReplies("fold-owner", "paper", "en")).resolves.toBe("saved");

    const save = rpc.mock.calls.find(([name]) => name === "om_save_project_correspondence")![1] as Record<string, any>;
    expect(save).toMatchObject({ p_user: "fold-owner", p_project: "paper", p_expected_updated_at: "2026-11-20T00:00:00Z" });
    expect(save.p_history.messages.map((message: { id: string; summary: string }) => [message.id, message.summary])).toEqual([
      ["approved", "Approved summary"], ["reply", "Lin kept the original appendix text and sent revisions."]
    ]);
    expect(save.p_history.handoff).toMatchObject({ state: "waiting", sourceIds: ["reply"] });
    expect(save.p_history.milestones).toEqual([{ title: "Revised papers sent", summary: "Lin sent the revised English version.", sourceId: "reply" }]);
    expect(mocks.model).toHaveBeenCalledTimes(2);
    for (const call of mocks.model.mock.calls) expect(call[2].backgroundPrompt).toContain("Write in English.");
  });

  it("asks for an overview reassessment when the project has a saved overview status", async () => {
    database({ context: { state: "waiting", status: "Saved", nextStep: "x", sourceId: "" } });
    modelReplies();
    await expect(foldLinkedConversationReplies("overview-owner", "paper", "en")).resolves.toBe("saved_with_overview");
  });

  it("does nothing when no new replies exist", async () => {
    const rpc = database({ live: [] });
    await expect(foldLinkedConversationReplies("current-owner", "paper", "en")).resolves.toBe("current");
    expect(mocks.model).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("om_save_project_correspondence", expect.anything());
  });

  it("lets a concurrent project edit win and backs off instead of re-running the model", async () => {
    database({ save: "stale" });
    modelReplies();
    await expect(foldLinkedConversationReplies("stale-owner", "paper", "en")).resolves.toBe("stale");
    const pending = { emails: [{ ...source("reply"), fromLinkedConversation: true }], files: [], milestones: [], handoff: null, unavailableCount: 0 } as never;
    expect(linkedReplyFoldState("stale-owner", "paper", pending)).toBeNull();
    expect(linkedReplyFoldState("fresh-owner", "paper", pending)).toBe("due");
  });

  it("reports a fold in progress and never starts two for one project", async () => {
    database();
    modelReplies();
    const first = foldLinkedConversationReplies("busy-owner", "paper", "en");
    const second = foldLinkedConversationReplies("busy-owner", "paper", "en");
    expect(linkedReplyFoldState("busy-owner", "paper", null)).toBe("running");
    await expect(first).resolves.toBe("saved");
    await expect(second).resolves.toBe("saved");
    expect(mocks.model).toHaveBeenCalledTimes(2);
    expect(linkedReplyFoldState("busy-owner", "paper", null)).toBeNull();
  });
});

describe("linked replies in an account whose AI is off", () => {
  const account = "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
  function database(accounts: { data: unknown; error: unknown }) {
    const anchor = source("approved", account);
    const query = {
      select: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [{ body: source("later", account, "paper", "2026-11-20T08:15:00Z") }], error: null })
    };
    const rpc = vi.fn((name: string) => name === "om_updates_email_rows" ? query : { data: [anchor], error: null });
    const project = { status: "active", correspondence: { messages: [{ id: "approved", version: "v1", summary: "Approved summary" }], milestones: [], handoff: null } };
    const lookup = vi.fn(() => accounts);
    const from = (table: string) => table === "workspace_plans"
      ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => ({ data: project, error: null }) }) }) }) }
      : table === "email_accounts" ? { select: () => ({ eq: () => ({ in: lookup }) }) } : attachments();
    mocks.db.mockReturnValue({ rpc, from });
    return { rpc, lookup };
  }

  it("shows the reply to its reader as an excerpt without summarizing or folding it", async () => {
    const { rpc, lookup } = database({ data: [{ id: account, ai_enabled: false }], error: null });
    mocks.ai.mockResolvedValue({ available: true });
    const history = await getProjectCorrespondence("paused-owner", "paper", true, { summarizeLive: true, locale: "en", includeAiPaused: true });
    expect(history?.emails.find(email => email.id === "later")).toMatchObject({ fromLinkedConversation: true, aiPaused: true, summary: "Paper revision notes" });
    expect(rpc).toHaveBeenCalledWith("om_updates_email_rows", expect.objectContaining({ p_automatic: false }));
    expect(lookup).toHaveBeenCalledWith("id", [account]);
    expect(mocks.model).not.toHaveBeenCalled();
    expect(linkedReplyFoldState("paused-owner", "paper", history)).toBeNull();
  });

  it("treats the reply normally when the account's AI is on", async () => {
    database({ data: [{ id: account, ai_enabled: true }], error: null });
    const history = await getProjectCorrespondence("enabled-owner", "paper", true, { includeAiPaused: true });
    expect(history?.emails.find(email => email.id === "later")?.aiPaused).toBeUndefined();
    expect(linkedReplyFoldState("enabled-owner", "paper", history)).toBe("due");
  });

  it("hides new replies rather than guessing when the account check fails, and keeps AI callers on AI-enabled mail", async () => {
    database({ data: null, error: { message: "down" } });
    const hidden = await getProjectCorrespondence("unknown-owner", "paper", true, { includeAiPaused: true });
    expect(hidden?.emails.map(email => email.id)).toEqual(["approved"]);
    const { rpc, lookup } = database({ data: [], error: null });
    await getProjectCorrespondence("model-owner", "paper", true);
    expect(rpc).toHaveBeenCalledWith("om_updates_email_rows", expect.objectContaining({ p_automatic: true }));
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("saving a project's emails without AI", () => {
  function database(previous: unknown = null) {
    const pool = [source("first"), { ...source("second"), subject: "Venue booking" }];
    const rpc = vi.fn((name: string, args: { p_ids?: string[] }) => name === "om_save_project_correspondence"
      ? { data: "saved", error: null }
      : { data: pool.filter(row => args.p_ids?.includes(row.id)), error: null });
    const row = previous ? { title: "Papers", summary: "Transit equity papers", updated_at: "t1", correspondence: previous } : null;
    const from = (table: string) => table === "workspace_plans"
      ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => ({ data: row, error: null }) }) }) }) }
      : attachments();
    mocks.db.mockReturnValue({ rpc, from });
    return rpc;
  }
  const saved = (rpc: ReturnType<typeof database>) =>
    (rpc.mock.calls.find(([name]) => name === "om_save_project_correspondence")![1] as unknown as { p_history: { messages: unknown[]; milestones: unknown[]; handoff: unknown } }).p_history;

  it("adds the emails with their subjects instead of failing, and asks no model", async () => {
    mocks.ai.mockResolvedValue({ available: false });
    const rpc = database();
    await saveCorrespondenceProject("owner", { id: "p1", title: "Papers", description: "Transit equity papers", ids: ["first", "second"], locale: "en" });
    expect(mocks.model).not.toHaveBeenCalled();
    expect(saved(rpc)).toEqual({ milestones: [], handoff: null, messages: [
      { id: "first", version: "v1", accountRevision: null, summary: "Research", plain: true },
      { id: "second", version: "v1", accountRevision: null, summary: "Venue booking", plain: true },
    ] });
  });

  it("rewrites those plain lines once AI is connected", async () => {
    mocks.ai.mockResolvedValue({ available: true });
    mocks.model
      .mockResolvedValueOnce({ reply: JSON.stringify({ summaries: [
        { id: "first", summary: "Hale sent paper revision notes." }, { id: "second", summary: "Hale asked about the venue booking." },
      ] }) })
      .mockResolvedValueOnce({ reply: JSON.stringify({ milestones: [{ title: "Revisions sent", summary: "Hale sent the notes.", sourceId: "first" }],
        handoff: { state: "needs_review", status: "Check the notes.", nextStep: null, sourceIds: ["first"] } }) });
    const rpc = database({ messages: [
      { id: "first", version: "v1", accountRevision: null, summary: "Research", plain: true },
    ], milestones: [], handoff: null });
    await saveCorrespondenceProject("owner", { id: "p1", ids: ["second"], locale: "en", expectedUpdatedAt: "t1" });
    expect(saved(rpc).messages).toEqual([
      { id: "first", version: "v1", accountRevision: null, summary: "Hale sent paper revision notes." },
      { id: "second", version: "v1", accountRevision: null, summary: "Hale asked about the venue booking." },
    ]);
    expect(saved(rpc).milestones).toHaveLength(1);
  });
});
