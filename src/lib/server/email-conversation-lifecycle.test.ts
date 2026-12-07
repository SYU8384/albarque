import { describe, expect, it, vi } from "vitest";
import { latestAuthoredBody, lifecycleDecision, loadConversationSnapshot, nextBusinessCheck } from "./email-conversation-lifecycle";
import type { AgentRequestPayload, EmailConversationAssessment } from "@/lib/types";
const context: NonNullable<AgentRequestPayload["emailConversationContext"]> = { latestMessageId: "latest", complete: true, now: "2026-11-06T09:00:00Z", messages: [{ id: "latest", direction: "outgoing", sender: "me@example.com", recipients: ["them@example.com"], body: "Please send the signed contract by Tuesday.", receivedAt: "2026-11-06T09:00:00Z", queue: "review" }] };
const assessment = (nextActor: EmailConversationAssessment["nextActor"], evidence: string): EmailConversationAssessment => ({ nextActor, confidence: 0.99, reason: "The latest exchange establishes the next step.", evidence: [evidence] });
describe("automatic conversation lifecycle", () => {
 it("waits for a concrete outgoing request and schedules a business-day check", () => {
  expect(lifecycleDecision(context, assessment("other", "Please send the signed contract"), context.messages[0].body, new Date(context.now))).toMatchObject({ state: "other", nextCheckAt: "2026-11-11T09:00:00.000Z" });
 });
 it("returns an incoming request to the user", () => { expect(lifecycleDecision(context, assessment("user", "Please send the signed contract"), context.messages[0].body).state).toBe("user"); });
 it.each(["Thanks!", "Received, thank you.", "收到，谢谢！", "承知しました。ありがとうございます。"])("does not treat courtesy as completion: %s", body => { expect(lifecycleDecision(context, assessment("resolved", body), body).state).toBe("uncertain"); });
 it("rejects quoted old requests as evidence", () => {
  const body = latestAuthoredBody("Thanks!\n\nOn Monday, Alice wrote:\nPlease send the signed contract by Tuesday.");
  expect(body).toBe("Thanks!");
  expect(lifecycleDecision(context, assessment("other", "Please send the signed contract"), body).state).toBe("uncertain");
 });
 it("closes only explicit fulfilled obligations", () => { const body="The signed contract is accepted and the case is now closed. No further action is required."; expect(lifecycleDecision(context, assessment("resolved", body), body).state).toBe("resolved"); });
 it("keeps truncated context and low-confidence results visible", () => {
  expect(lifecycleDecision({ ...context, complete: false }, assessment("resolved", context.messages[0].body), context.messages[0].body).state).toBe("uncertain");
  expect(lifecycleDecision(context, { ...assessment("other", context.messages[0].body), confidence: 0.7 }, context.messages[0].body).state).toBe("uncertain");
 });
 it("preserves unresolved work on out-of-office and delivery replies", () => { const body="Automatic reply: I am out of office. Your request is closed."; expect(lifecycleDecision(context, assessment("resolved", body), body).state).toBe("uncertain"); });
 it("uses a default review interval instead of an invented past due date", () => {
  expect(lifecycleDecision(context, { ...assessment("other", context.messages[0].body), nextCheckAt: "2020-01-01" }, context.messages[0].body, new Date(context.now)).nextCheckAt).toBe(nextBusinessCheck(new Date(context.now)));
 });
});

it("does not mistake a short actionable reply for an acknowledgment", () => {
 const waiting = { ...context, messages: [{ ...context.messages[0], id: "prior", queue: "waiting" }, { ...context.messages[0], direction: "incoming" as const, body: "Please sign" }] };
 expect(lifecycleDecision(waiting, assessment("user", "Please sign"), "Please sign")).toMatchObject({ state: "user", preserve: false });
});
it("accepts a concise explicit Japanese completion with high-confidence context", () => {
 expect(lifecycleDecision(context, assessment("resolved", "承認しました"), "承認しました").state).toBe("resolved");
});

it("keeps the original check on a retried assessment and resurfaces an overdue backlog", () => {
 const body=context.messages[0].body;
 const waiting={...context,messages:[{...context.messages[0],queue:"waiting",nextCheckAt:"2026-11-10T09:00:00Z"}]};
 expect(lifecycleDecision(waiting,assessment("other",body),body,new Date("2026-11-09T09:00:00Z"))).toMatchObject({state:"other",nextCheckAt:"2026-11-10T09:00:00Z"});
 expect(lifecycleDecision(waiting,assessment("other",body),body,new Date("2026-11-12T09:00:00Z"))).toMatchObject({state:"uncertain",nextCheckAt:null});
 expect(lifecycleDecision(context,assessment("other",body),body,new Date("2026-11-12T09:00:00Z")).state).toBe("uncertain");
});

describe("Waiting after the account owner sends mail", () => {
 const sent = "先生\n\n申請書を添付いたします。ご確認のほど\nよろしくお願いいたします。";
 const outgoing = { ...context, messages: [{ ...context.messages[0], body: sent }] };
 const at = new Date(context.now);
 it("accepts a quote that crosses a hard line wrap or differs in width", () => {
  expect(lifecycleDecision(outgoing, assessment("other", "ご確認のほどよろしくお願いいたします"), sent, at).state).toBe("other");
  const wrapped = "Could you please review the attached form and\nlet me know if anything is missing?";
  expect(lifecycleDecision({ ...context, messages: [{ ...context.messages[0], body: wrapped }] }, assessment("other", "review the attached form and let me know"), wrapped, at).state).toBe("other");
 });
 it("still rejects a quote the mail does not contain", () => {
  expect(lifecycleDecision(outgoing, assessment("other", "来週までに返信します"), sent, at).state).toBe("uncertain");
 });
 it("waits on a fairly confident assessment of sent mail, but not of received mail", () => {
  const fairly = { ...assessment("other", "申請書を添付いたします"), confidence: 0.8 };
  expect(lifecycleDecision(outgoing, fairly, sent, at).state).toBe("other");
  const incoming = { ...context, messages: [{ ...outgoing.messages[0], direction: "incoming" as const }] };
  expect(lifecycleDecision(incoming, fairly, sent, at).state).toBe("uncertain");
  // Mail the owner starts answers nothing, so it is never closed on a fairly confident claim.
  expect(lifecycleDecision(outgoing, { ...fairly, nextActor: "resolved" }, sent, at).state).toBe("uncertain");
 });
 it("waits when the request sits in an earlier message the owner sent", () => {
  const followUp = "Attaching the corrected file as well.";
  const thread = { ...context, messages: [context.messages[0], { ...context.messages[0], id: "latest2", body: followUp }] };
  expect(lifecycleDecision(thread, assessment("other", "Please send the signed contract"), followUp, at).state).toBe("other");
  const theirs = { ...thread, messages: [{ ...context.messages[0], direction: "incoming" as const }, thread.messages[1]] };
  expect(lifecycleDecision(theirs, assessment("other", "Please send the signed contract"), followUp, at).state).toBe("uncertain");
 });
});

describe("closing a thread the owner's own reply finished", () => {
 const request = "请确认文献信息，并补充缺少的图表。";
 const reply = "老师您好，文献信息已确认无误，缺少的图1和图2已附上。";
 const exchange = { ...context, messages: [
  { ...context.messages[0], id: "theirs", direction: "incoming" as const, sender: "prof@example.com", body: request },
  { ...context.messages[0], id: "latest", body: reply },
 ] };
 const at = new Date(context.now);
 const fairly = (evidence: string) => ({ ...assessment("resolved", evidence), confidence: 0.8 });
 it("closes on a fairly confident assessment citing the reply", () => {
  expect(lifecycleDecision(exchange, fairly("缺少的图1和图2已附上"), reply, at).state).toBe("resolved");
 });
 it("accepts evidence from the request the reply answers", () => {
  expect(lifecycleDecision(exchange, fairly("补充缺少的图表"), reply, at).state).toBe("resolved");
 });
 it("still requires real evidence, enough confidence, complete context and a substantive reply", () => {
  expect(lifecycleDecision(exchange, fairly("下周再发"), reply, at).state).toBe("uncertain");
  expect(lifecycleDecision(exchange, { ...fairly("缺少的图1和图2已附上"), confidence: 0.6 }, reply, at).state).toBe("uncertain");
  expect(lifecycleDecision({ ...exchange, complete: false }, fairly("缺少的图1和图2已附上"), reply, at).state).toBe("uncertain");
  const thanks = { ...exchange, messages: [exchange.messages[0], { ...exchange.messages[1], body: "谢谢！" }] };
  expect(lifecycleDecision(thanks, fairly("补充缺少的图表"), "谢谢！", at).state).toBe("uncertain");
 });
 it("keeps the stricter bar when the latest message is someone else's", () => {
  const theirs = { ...exchange, messages: [{ ...exchange.messages[1], direction: "outgoing" as const }, { ...exchange.messages[0], id: "latest" }] };
  expect(lifecycleDecision(theirs, fairly("补充缺少的图表"), request, at).state).toBe("uncertain");
 });
});

describe("loadConversationSnapshot bounds and quote stripping", () => {
  it("strips quoted reply history per message and enforces 2000/8000 character caps", async () => {
    const longAuthored = "A".repeat(2500);
    const messages = [
      { id: "m1", direction: "incoming", sender: "a@example.com", recipients: ["me@example.com"], text_body: longAuthored, html_body: null, received_at: "2026-11-01T00:00:00Z", triage_queue: "fyi", triage_disposition: "inbox" },
      { id: "m2", direction: "outgoing", sender: "me@example.com", recipients: ["a@example.com"], text_body: "B".repeat(2000), html_body: null, received_at: "2026-11-02T00:00:00Z", triage_queue: "waiting", triage_disposition: "inbox" },
      { id: "m3", direction: "incoming", sender: "a@example.com", recipients: ["me@example.com"], text_body: "C".repeat(2000), html_body: null, received_at: "2026-11-03T00:00:00Z", triage_queue: "review", triage_disposition: "inbox" },
      { id: "m4", direction: "outgoing", sender: "me@example.com", recipients: ["a@example.com"], text_body: "D".repeat(2000), html_body: null, received_at: "2026-11-04T00:00:00Z", triage_queue: "waiting", triage_disposition: "inbox" },
      { id: "m5", direction: "incoming", sender: "a@example.com", recipients: ["me@example.com"], text_body: "Fifth msg\n\nOn Mon wrote:\n> old quoted text repeated", html_body: null, received_at: "2026-11-05T00:00:00Z", triage_queue: "review", triage_disposition: "inbox" },
      { id: "m6", direction: "incoming", sender: "a@example.com", recipients: ["me@example.com"], text_body: "E".repeat(2500), html_body: null, received_at: "2026-11-06T00:00:00Z", triage_queue: "review", triage_disposition: "inbox" },
    ];
    const db = { rpc: vi.fn(async () => ({ data: { complete: true, versions: [], messages }, error: null })) };
    const snap = await loadConversationSnapshot("user-1", "m6", db as never);
    expect(snap).not.toBeNull();
    expect(snap!.context.messages[0].body).toHaveLength(0);
    expect(snap!.context.messages[4].body).toBe("Fifth msg");
    expect(snap!.context.messages[4].body).not.toContain("old quoted text repeated");
    expect(snap!.context.messages[5].body).toHaveLength(2000);
    const totalChars = snap!.context.messages.reduce((sum, msg) => sum + msg.body.length, 0);
    expect(totalChars).toBeLessThanOrEqual(8000);
    expect(snap!.context.complete).toBe(false);
  });
});
