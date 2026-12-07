import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ workflow: vi.fn(), usage: vi.fn(), access: vi.fn(), correspondence: vi.fn() }));
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: mocks.workflow }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: mocks.usage }));
vi.mock("./ai-capabilities", () => ({ requireAiAccess: mocks.access }));
vi.mock("./manager-chat-runs", () => ({ enqueueManagerChat: vi.fn(), listManagerChatRuns: vi.fn() }));
vi.mock("./project-correspondence", async importActual => ({ ...await importActual<typeof import("./project-correspondence")>(), getProjectCorrespondence: mocks.correspondence }));
import { executeProjectChat, parseProjectChatContext, parseProjectChatResult } from "./project-chat";
const id = "10000000-0000-4000-8000-000000000001", now = "2026-11-07T12:00:00Z";
const milestone = { id, title: "Prepare draft", status: "open", due_at: null, updated_at: now };
const result = () => ({ reply: "Updated.", event: { title: "Meeting", summary: "Agreed the next step.", occurredAt: "2026-11-06T12:00:00Z" }, handoff: { state: "your_turn", status: "Revisions agreed", nextStep: "Prepare draft" }, milestones: [{ operation: "update", id, title: "Prepare draft", status: "done", dueAt: null }] });
beforeEach(() => { vi.clearAllMocks(); mocks.correspondence.mockResolvedValue(null); mocks.access.mockResolvedValue({}); });
it("validates project scope and strips untrusted context fields", () => {
  expect(parseProjectChatContext({ projectId: id, secret: "forged" })).toEqual({ projectId: id });
  expect(() => parseProjectChatContext({ projectId: "other" })).toThrow();
});
it("grounds milestone updates in existing IDs and revisions", () => {
  expect(parseProjectChatResult(result(), [milestone], now)?.milestones[0]).toMatchObject({ id, expectedUpdatedAt: now, status: "done" });
});
it.each(["foreign", "duplicate", "future", "badDate", "unscoped", "duplicateTitle"])("rejects unsafe structured output: %s", kind => {
  const value = result();
  if (kind === "foreign") value.milestones[0].id = "20000000-0000-4000-8000-000000000001";
  if (kind === "duplicate") value.milestones.push({ ...value.milestones[0] });
  if (kind === "future") value.event.occurredAt = "2099-01-01T00:00:00Z";
  if (kind === "badDate") value.event.occurredAt = "yesterday";
  if (kind === "unscoped") Object.assign(value, { event: null });
  if (kind === "duplicateTitle") Object.assign(value.milestones[0], { operation: "create", id: null });
  expect(parseProjectChatResult(value, [milestone], now)).toBeNull();
});
it("permits answers without manufacturing events or milestone changes", () => {
  expect(parseProjectChatResult({ reply: "The next recorded step is to prepare a draft.", event: null, handoff: null, milestones: [] }, [], now)).toMatchObject({ event: null, milestones: [] });
});
function database(projectOverride = {}) {
  const project = { id, title: "Work", status: "active", summary: "Context", updated_at: now, project_chat_conversation_id: id, project_context: null, ...projectOverride };
  const db = { rpc: vi.fn().mockResolvedValue({ data: { reply: "Updated.", citations: [], proposedMutations: [] }, error: null }), from: vi.fn((table: string) => {
    const query = { select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: table === "workspace_project_milestones" ? [milestone] : [], error: null }), maybeSingle: vi.fn().mockResolvedValue({ data: project, error: null }) };
    return query;
  }) };
  return db;
}
const job = { id, user_id: "owner", turn_id: id, conversation_id: id, lease_token: id, payload: { mode: "chat", projectChat: { projectId: id }, userMessage: "We met yesterday and completed the draft.", locale: "en" } };
it("executes without browser signals or write tools, fences and atomically publishes", async () => {
  const db = database(), fence = vi.fn().mockResolvedValue(undefined);
  mocks.workflow.mockResolvedValue({ reply: JSON.stringify(result()) });
  await executeProjectChat(job as never, fence, db as never);
  expect(fence.mock.calls).toEqual([[true], []]);
  expect(mocks.workflow).toHaveBeenCalledWith("owner", expect.anything(), expect.objectContaining({ disableTools: true, automaticInference: false }));
  expect(db.rpc).toHaveBeenCalledWith("om_publish_project_chat", expect.objectContaining({ p_run: id, p_token: id, p_project: id, p_expected: now }));
  expect(mocks.usage).toHaveBeenCalledWith(expect.objectContaining({ source: "chat", success: true }));
});
it("carries forward the saved mail review during a project chat update", async () => {
  const db = database({ project_context: { reviewedMailThrough: now } });
  const draft = result();
  Object.assign(draft.handoff, { reviewedMailThrough: "2099-01-01T00:00:00Z" });
  mocks.workflow.mockResolvedValue({ reply: JSON.stringify(draft) });
  await executeProjectChat(job as never, vi.fn().mockResolvedValue(undefined), db as never);
  expect(db.rpc).toHaveBeenCalledWith("om_publish_project_chat", expect.objectContaining({
    p_result: expect.objectContaining({ handoff: expect.objectContaining({ reviewedMailThrough: now }) })
  }));
});
it("rejects a forged project/conversation binding before inference", async () => {
  const db = database({ project_chat_conversation_id: "foreign" });
  await expect(executeProjectChat(job as never, vi.fn(), db as never)).rejects.toThrow("changed");
  expect(mocks.workflow).not.toHaveBeenCalled(); expect(db.rpc).not.toHaveBeenCalled();
});
it("never publishes malformed inference or after a lost lease", async () => {
  const db = database(); mocks.workflow.mockResolvedValue({ reply: "invalid" });
  await expect(executeProjectChat(job as never, vi.fn(), db as never)).rejects.toThrow("saved"); expect(db.rpc).not.toHaveBeenCalled();
  mocks.workflow.mockResolvedValue({ reply: JSON.stringify(result()) });
  const fence = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("lease lost"));
  await expect(executeProjectChat(job as never, fence, db as never)).rejects.toThrow("lease lost"); expect(db.rpc).not.toHaveBeenCalled();
});

it("preserves archive/restore intent and rejects mutations to deleted objectives", () => {
 const value = result(); Object.assign(value.milestones[0], { action: "archive", status: "done" });
 expect(parseProjectChatResult(value, [{ ...milestone, status: "done" }], now)?.milestones[0]).toMatchObject({ action: "archive", status: "done" });
 expect(parseProjectChatResult(value, [{ ...milestone, deleted_at: now }], now)).toBeNull();
 Object.assign(value.milestones[0], { action: "erase_everything" });
 expect(parseProjectChatResult(value, [milestone], now)).toBeNull();
});
it("accepts bounded introduction changes with a timeline event and refuses unsourced introduction-only changes", () => {
 expect(parseProjectChatResult({ ...result(), overview: "A research collaboration" }, [milestone], now)?.overview).toBe("A research collaboration");
 expect(parseProjectChatResult({ reply: "Updated", overview: "Text", event: null, handoff: null, milestones: [] }, [], now)).toBeNull();
});