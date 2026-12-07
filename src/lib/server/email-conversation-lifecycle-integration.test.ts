import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseLike } from "./email-triage-types";
const run = vi.hoisted(() => vi.fn());
const usage = vi.hoisted(() => vi.fn());
const capabilities = vi.hoisted(() => vi.fn());
vi.mock("./agent-invocation", () => ({ resolveAgentInvocation: async () => ({ run }) }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: usage }));
vi.mock("./ai-capabilities", () => ({ getAiCapabilities: capabilities }));
import { triageOutgoingConversation } from "./email-conversation-lifecycle";
const body = "Please send the signed contract by Tuesday.";
const source = { id: "sent", user_id: "owner", account_id: "account", provider: "gmail", sender: "me@example.com", recipients: ["them@example.com"], subject: "Contract", direction: "outgoing", received_at: "2026-11-03T09:00:00Z", message_id: "<sent@example.com>", references_header: [], text_body: body, html_body: null, triage_queue: "review", triage_disposition: "inbox", triage_user_locked_fields: [] as string[] };
const triage = { queue: "waiting", disposition: "inbox", priority: "medium", flags: [], action: "wait", conversation: { nextActor: "other", confidence: 0.99, reason: "A signed contract is requested.", evidence: ["Please send the signed contract"] } };
function database(overrides: Partial<typeof source> = {}) {
 const row = { ...source, ...overrides };
 const rpc = vi.fn(async (name: string) => ({ error: null, data: name === "om_email_conversation_snapshot" ? { complete: true, versions: [[row.id, row.message_id]], messages: [row] } : { applied: true } }));
 const q = { select: () => q, eq: () => q, single: async () => ({ data: row, error: null }) };
 return { db: { rpc, from: () => q } as unknown as SupabaseLike, rpc };
}
beforeEach(() => { vi.setSystemTime(new Date("2026-11-04T09:00:00Z")); vi.clearAllMocks(); capabilities.mockResolvedValue({ permitted: true }); usage.mockResolvedValue(undefined); run.mockResolvedValue({ emailTriage: triage }); });
afterEach(() => vi.useRealTimers());
describe("durable outgoing conversation assessment", () => {
 it("uses exact exchange context, meters one call and applies Waiting with a next check", async () => {
  const { db, rpc } = database(); await triageOutgoingConversation("owner", "sent", db, { runtimeModel: "assigned-model" }, "job");
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ mode: "triage_email_event", emailConversationContext: expect.objectContaining({ latestMessageId: "sent" }) }), expect.objectContaining({ disableTools: true, model: "assigned-model", usageContext: { messageId: "sent" } }));
  expect(usage).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenLastCalledWith("om_apply_email_conversation_lifecycle", expect.objectContaining({ p_state: "other", p_versions: [["sent", "<sent@example.com>"]], p_next_check: expect.any(String) }));
 });
 it("does not let an older outgoing job act on a newer reply", async () => { const { db }=database({ id: "newer" }); await triageOutgoingConversation("owner", "sent", db, {}, "job"); expect(run).not.toHaveBeenCalled(); });
 it("preserves explicit user corrections", async () => { const { db, rpc }=database({ triage_user_locked_fields: ["queue"] }); await triageOutgoingConversation("owner", "sent", db, {}, "job"); expect(run).not.toHaveBeenCalled(); expect(rpc).toHaveBeenCalledTimes(1); });
 it("retains runtime capacity failures for durable retry without changing conversation state", async () => {
  const { db, rpc }=database(); run.mockRejectedValue(new Error("LLM_BLOCKED: capacity_wait"));
  await expect(triageOutgoingConversation("owner", "sent", db, {}, "job")).rejects.toThrow("capacity_wait");
  expect(usage).toHaveBeenCalledTimes(1); expect(rpc).toHaveBeenCalledTimes(1);
 });
 it("records a malformed provider response once and leaves it retryable", async () => { const {db}=database(); run.mockResolvedValue({ error: "Malformed response" }); await expect(triageOutgoingConversation("owner","sent",db,{},"job")).rejects.toThrow("Malformed response"); expect(usage).toHaveBeenCalledTimes(1); });
 it("surfaces overdue checks without another model call or email send", async () => { const {db,rpc}=database(); await triageOutgoingConversation("owner","sent",db,{},"automatic_conversation_due"); expect(run).not.toHaveBeenCalled(); expect(rpc).toHaveBeenLastCalledWith("om_apply_email_conversation_lifecycle",expect.objectContaining({p_state:"due"})); });
 it("honors paid automation access", async () => { const {db}=database(); capabilities.mockResolvedValue({permitted:false}); await triageOutgoingConversation("owner","sent",db,{},"job"); expect(run).not.toHaveBeenCalled(); });
});
