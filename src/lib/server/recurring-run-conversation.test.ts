import { beforeEach, describe, expect, it, vi } from "vitest";
import { openRunFollowUp, parseRunTarget, resolveRunConversation, runThreadIdentity } from "./recurring-run-conversation";
import { parseRunReply, prepareRunReply, requestsRunDraft } from "./recurring-run-reply";

const mock = vi.hoisted(() => ({
  linkFailure: vi.fn(), database: vi.fn(), ai: vi.fn(), run: vi.fn(), route: vi.fn(), connection: vi.fn(), usage: vi.fn(), getDraft: vi.fn(), createDraft: vi.fn(), primary: vi.fn(),
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: mock.database }));
vi.mock("./ai-capabilities", () => ({ requireAiAccess: mock.ai }));
vi.mock("./direct-provider", async original => ({
  ...await original<typeof import("./direct-provider")>(), callDirectModel: mock.run, resolveDirectConnection: mock.connection,
}));
vi.mock("./llm-routing", async original => ({
  ...await original<typeof import("./llm-routing")>(), runWithLlmRouting: mock.route,
}));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: mock.usage }));
vi.mock("./email-drafts", () => ({ getStandaloneEmailDraft: mock.getDraft, createStandaloneEmailDraft: mock.createDraft }));
vi.mock("./mail-account-defaults", () => ({ getPrimaryMailAccountId: mock.primary }));
vi.mock("./mail-accounts", () => ({ listMailAccounts: async () => [] }));

const taskId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const runId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const otherRunId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const target = { taskId, runId };
const first = { title: "First office", url: "https://example.test/1", snippet: "Contact first@example.test" };
const second = { title: "Second office", url: "https://example.test/2", snippet: "No contact listed." };
const matches = [first, second];
const options = { userId: "owner", target, locale: "en" as const, instruction: "Ask both offices about eligibility.", turnKey: "turn-1" };
type Row = Record<string, any>;
const tableRows: Record<string, Row[]> = {};
const saved = new Map<string, Row>();
function from(table: string) {
  const selected = () => tableRows[table].filter(row => Object.entries(filters).every(([key, value]) => row[key] === value));
  const filters: Record<string, unknown> = {};
  const query = {
    select: () => query, order: () => query,
    eq: (field: string, value: unknown) => { filters[field] = value; return query; },
    maybeSingle: async () => ({ data: selected()[0] ?? null, error: null }),
    then: (callback: (value: unknown) => unknown) => Promise.resolve({ data: selected(), error: null }).then(callback),
    upsert: async (row: Row) => {
      if (table === "manager_conversation_messages" && row.metadata?.emailDraftId && mock.linkFailure()) {
        return { error: new Error("Temporary write failure") };
      }
      if (!tableRows[table].some(other => other.id === row.id)) tableRows[table].push({ ...row, created_at: new Date().toISOString() });
      return { error: null };
    },
  };
  return query;
}
const plans = matches.map((match, source) => ({ source, subject: match.title, body: "Could you confirm eligibility?", toEmails: ["first@example.test", "invented@example.test"] }));
const result = (drafts: typeof plans) => JSON.stringify({ reply: "Here are the details.", drafts });
beforeEach(() => {
  vi.clearAllMocks();
  mock.linkFailure.mockReset();
  mock.database.mockReturnValue({ from });
  mock.connection.mockResolvedValue({ baseUrl: "https://example.test", apiKey: "test", protocol: "openai-responses" });
  mock.route.mockImplementation(async ({ invoke }) => {
    const observed = await invoke({ connection: { runtime_ref: "account", applied_version: 5 }, model: { model_key: "assigned" } });
    if (!observed.valid) throw new Error("LLM_BLOCKED: invalid_output");
    return { value: observed.value };
  });
  mock.getDraft.mockImplementation(async (_owner, id) => saved.get(id) ?? null);
  mock.createDraft.mockImplementation(async input => {
    const draft = { id: input.clientDraftId, state: "draft", subject: input.subject, suggestedReply: input.body };
    saved.set(draft.id, draft); return draft;
  });
  saved.clear();
  tableRows.manager_recurring_tasks = [{ id: taskId, user_id: "owner", title: "Weekly search", revision: 1 }];
  tableRows.manager_recurring_task_runs = [runId, otherRunId].map(id => ({ id, user_id: "owner", task_id: taskId,
    outcome: "baseline", revision: 1, matches, created_at: "2026-11-30T06:56:00Z" }));
  tableRows.manager_conversations = []; tableRows.manager_conversation_messages = [];
});
describe("recurring run conversations", () => {
  it("rejects invalid IDs, cross-tenant reads and mismatched task/run pairs before writing", async () => {
    expect(() => parseRunTarget({ ...target, runId: "bad" })).toThrow("RUN_INVALID");
    await expect(resolveRunConversation("other", target, "en")).rejects.toThrow("RUN_MISSING");
    await expect(resolveRunConversation("owner", { ...target, taskId: otherRunId }, "en")).rejects.toThrow("RUN_MISSING");
    expect(tableRows.manager_conversations).toHaveLength(0);
  });
  it("keeps passive reads side-effect free and creates one conversation per run on simultaneous opens", async () => {
    const empty = await resolveRunConversation("owner", target, "en", false);
    expect(empty.messages).toEqual([]); expect(tableRows.manager_conversations).toHaveLength(0);
    const [one, two] = await Promise.all([resolveRunConversation("owner", target, "en"), resolveRunConversation("owner", target, "en")]);
    expect(one).toEqual(two); expect(tableRows.manager_conversation_messages).toHaveLength(1);
    expect((await resolveRunConversation("owner", { ...target, runId: otherRunId }, "en")).conversationId).not.toBe(one.conversationId);
    expect(runThreadIdentity("other", runId).conversationId).not.toBe(one.conversationId);
  });
  it("rejects unowned source URLs and never invokes the model for them", async () => {
    await expect(prepareRunReply({ ...options, matchUrl: "https://other.test/" })).rejects.toThrow("RUN_MISSING");
    expect(mock.run).not.toHaveBeenCalled();
  });
  it("reuses a follow-up draft link on retry and fences writes to that run", async () => {
    const fence = vi.fn(async () => {});
    const db = mock.database();
    const run = await openRunFollowUp("owner", target, "en", "turn-1", first.url, fence, db);
    const retry = await openRunFollowUp("owner", target, "en", "turn-1", first.url, fence, db);
    const draft = run.draftFor(0);
    expect(run.selected).toBe(0);
    expect(retry.draftFor(0).id).toBe(draft.id);
    expect(retry.draftFor(1).id).not.toBe(draft.id);
    expect(() => run.draftFor(2)).toThrow("RUN_MISSING");
    await draft.link();
    await retry.draftFor(0).link();
    expect(fence).toHaveBeenCalledTimes(2);
    const thread = await resolveRunConversation("owner", target, "en", false);
    expect(thread.messages).toHaveLength(1);
    expect(thread.messages[0].emailDraftId).toBe(draft.id);
    fence.mockRejectedValueOnce(new Error("lease lost"));
    await expect(run.draftFor(1).link()).rejects.toThrow("lease lost");
    expect((await resolveRunConversation("owner", target, "en", false)).messages).toEqual(thread.messages);
  });

  it("creates separate protected drafts and links each one to its run without copying bodies into chat", async () => {
    mock.run.mockResolvedValue({ text: result(plans), toolCalls: [], stopReason: "stop" });
    const prepared = await prepareRunReply(options);
    expect(prepared.drafts).toHaveLength(2);
    expect(mock.createDraft.mock.calls.map(([input]) => input.toEmails)).toEqual([["first@example.test"], []]);
    const { messages } = await resolveRunConversation("owner", target, "ja", false);
    expect(messages.map(m => m.emailDraftId)).toEqual(prepared.drafts.map(d => d.id));
    expect(JSON.stringify(messages)).not.toContain(plans[0].body);
    expect((await resolveRunConversation("owner", { ...target, runId: otherRunId }, "en", false)).messages).toEqual([]);
  });
  it("retries a lost draft link without another model call or draft", async () => {
    mock.run.mockResolvedValue({ text: result([plans[0]]), toolCalls: [], stopReason: "stop" });
    mock.linkFailure.mockReturnValueOnce(true);
    const request = { ...options, matchUrl: first.url };
    await expect(prepareRunReply(request)).rejects.toThrow("RUN_CONVERSATION_FAILED");
    expect((await resolveRunConversation("owner", target, "en", false)).messages).toEqual([]);
    const { drafts: [draft] } = await prepareRunReply(request);
    const thread = await resolveRunConversation("owner", target, "en", false);
    expect(thread.messages.map(message => message.emailDraftId)).toEqual([draft.id]);
    expect(tableRows.manager_conversations).toHaveLength(1);
    expect(mock.run).toHaveBeenCalledTimes(1);
    expect(mock.createDraft).toHaveBeenCalledTimes(1);
  });

  it("reopens user edits after repeated draft clicks and rejects non-editable drafts", async () => {
    mock.run.mockResolvedValue({ text: result([plans[0]]), toolCalls: [], stopReason: "stop" });
    const request = { ...options, matchUrl: first.url };
    const { drafts: [draft] } = await prepareRunReply(request);
    saved.get(draft.id)!.suggestedReply = "My edits.";
    expect((await prepareRunReply(request)).drafts[0].suggestedReply).toBe("My edits.");
    expect(mock.run).toHaveBeenCalledTimes(1);
    saved.get(draft.id)!.state = "sent";
    await expect(prepareRunReply(request)).rejects.toThrow("no longer editable");
    expect(mock.createDraft).toHaveBeenCalledTimes(1);
  });
  it("rejects unexpected model actions, duplicate indices and invalid generated content", async () => {
    expect(requestsRunDraft("Do not draft anything.")).toBe(false);
    mock.run.mockResolvedValue({ text: result(plans), toolCalls: [], stopReason: "stop" });
    await expect(prepareRunReply({ ...options, instruction: "Summarize these sources." })).rejects.toThrow("RUN_REPLY_UNAVAILABLE");
    expect(mock.createDraft).not.toHaveBeenCalled();
    expect(() => parseRunReply(result([plans[0], plans[0]]), matches, "")).toThrow();
    expect(() => parseRunReply(result([plans[1]]), matches, "", 0)).toThrow();
    expect(() => parseRunReply("invalid", matches, "")).toThrow();
  });
  it("sends one strict reply-and-drafts schema through the Responses adapter and meters the real wire response", async () => {
    const { callDirectModel } = await vi.importActual<typeof import("./direct-provider")>("./direct-provider");
    const receiptId = "aaaaaaaa-1234-1234-1234-aaaaaaaaaaaa";
    const wire = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({
      id: "resp_test", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: result([]) }] }],
      usage: { input_tokens: 42, output_tokens: 13, total_tokens: 55 },
    }, { headers: { "x-albarque-usage-id": receiptId } }));
    mock.run.mockImplementationOnce(input => callDirectModel(input, wire));
    expect((await prepareRunReply({ ...options, instruction: "Why did this run fail?" })).reply).toBe("Here are the details.");
    const request = JSON.parse(String(wire.mock.calls[0][1]?.body));
    expect(request.text.format).toMatchObject({ type: "json_schema", strict: true, name: "recurring_run_reply",
      schema: { required: ["reply", "drafts"], additionalProperties: false, properties: { reply: { type: "string" }, drafts: { type: "array" } } } });
    expect(request.tools).toBeUndefined();
    expect(request.store).toBe(false);
    expect(mock.connection).toHaveBeenCalledWith("account", 5, "assigned");
    expect(mock.route.mock.calls[0][0]).toMatchObject({ userId: "owner", usageContext: { runId, purpose: "recurring_run_conversation" } });
    expect(mock.usage).toHaveBeenCalledWith(expect.objectContaining({ success: true, runtimeModel: "assigned",
      response: expect.objectContaining({ reply: "", runtimeMetadata: { responseId: "resp_test", usage: expect.objectContaining({ inputTokens: 42, outputTokens: 13 }) } }) }));
    expect(JSON.stringify(mock.usage.mock.calls)).not.toContain(first.title);
  });

  it.each(["length", "max_tokens", "tool_calls"])("rejects a %s completion even if it contains valid-looking JSON", async stopReason => {
    mock.run.mockResolvedValueOnce({ text: result(plans), toolCalls: [], stopReason });
    await expect(prepareRunReply(options)).rejects.toThrow("RUN_REPLY_UNAVAILABLE");
    expect(mock.createDraft).not.toHaveBeenCalled();
    expect(mock.usage).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
  });

  it("rejects the old nested agent envelope and extra actions without saving a draft", async () => {
    for (const text of [JSON.stringify({ reply: result(plans), citations: [], proposedMutations: [] }),
      JSON.stringify({ reply: "Done.", drafts: plans, send: true })]) {
      mock.run.mockResolvedValueOnce({ text, toolCalls: [], stopReason: "stop" });
      await expect(prepareRunReply(options)).rejects.toThrow("RUN_REPLY_UNAVAILABLE");
    }
    expect(mock.createDraft).not.toHaveBeenCalled();
  });

  it("answers a failed run with its own context and previous discussion without email side effects", async () => {
    tableRows.manager_recurring_task_runs[0].outcome = "failed";
    const thread = await resolveRunConversation("owner", target, "en");
    tableRows.manager_conversation_messages.push({ id: "previous", role: "user", body: "Our earlier question", user_id: "owner", conversation_id: thread.conversationId });
    mock.run.mockResolvedValue({ text: result([]), toolCalls: [], stopReason: "end_turn" });
    const response = await prepareRunReply({ ...options, instruction: "What went wrong?" });
    expect(response.reply).toBe("Here are the details.");
    expect(mock.run.mock.calls[0][0].messages[1].content).toContain("Our earlier question");
    expect(mock.run.mock.calls[0][0].messages[1].content).toContain('"outcome":"failed"');
    expect(mock.createDraft).not.toHaveBeenCalled();
  });
});
