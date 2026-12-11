import { buildCalendarMoveProposal, calendarMoveGuard } from "./email-calendar-move";
import { currentTriageEvidence } from "@/lib/email-triage-evidence";
import { selectTodayEmailObligations } from "@/lib/today-activity";
import { afterEach, expect, it, vi } from "vitest";
import { resolveAgentTriageWithServerPolicy } from "./email-triage-policy-resolution";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";
import type { InboundEmailEvent, AgentEmailTriageResult, InboxMessageListItem } from "@/lib/types";

// These tests pass a stand-in database without tables; no sender here asked for AI reading.
vi.mock("./email-sender-ai", async (original) => ({ ...await original<typeof import("./email-sender-ai")>(), senderReadsWithAi: async () => false }));
const eventDefaults: Omit<InboundEmailEvent,"from"|"subject"|"text"> = {userId:"owner",resendEmailId:"fixture",routeKey:"fixture",to:[],cc:[],bcc:[],messageId:"<fixture@example.com>",references:[],receivedAt:"2026-11-02T00:00:00Z",attachments:[],verificationMatched:false};
const model: AgentEmailTriageResult = { relevance:"actionable_work", action:"do", confidence:0.99, evidence:["Please review"], reason:"Please review", summary:"Delivered", suggestedAction:"Review delivery", queue:"to_do",priority:"high",disposition:"inbox",flags:["deadline"],dueAt:"2026-11-03T00:00:00Z",topicSlugs:[],customLabelSlugs:[] };
it("does not let model confidence or optional delivery CTAs create an obligation", async () => {
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"notification@shop.example",subject:"Your package was delivered",text:"Delivered today. Please review your delivery experience."},{sender:"notification@shop.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage).toMatchObject({queue:"fyi",action:"none",priority:"low",flags:[]});
 expect(result.triage.dueAt).toBeUndefined();
 expect(result.classifierSource).toBe("policy_guard");
});
it("rescues a real delivery exception from model FYI",async()=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",{...model,queue:"fyi",action:"none"},{...eventDefaults,from:"notification@shop.example",subject:"Delivery failed",text:"Please arrange redelivery."},{sender:"notification@shop.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage).toMatchObject({queue:"to_do",action:"do",disposition:"inbox"});
});

it("does not reopen a quoted old request on a simple acknowledgement",async()=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"person@example.com",subject:"Re: Please submit the application",text:"Thanks, received.\n\nOn Monday Person wrote:\n> Please submit the application."},{sender:"person@example.com"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage).toMatchObject({queue:"fyi",action:"none",flags:[]});
});

it("never restores provider Spam because a delivery notice looks routine",async()=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"notification@shop.example",subject:"Your package was delivered",text:"Delivered today.",gmailLabels:["SPAM"]},{sender:"notification@shop.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage).toMatchObject({queue:"fyi",disposition:"spam",action:"none"});
});

it("does not suppress a code review because its discussion mentions delivery or receipts", async () => {
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"notifications@github.com",subject:"Re: gateway review (PR #123)",text:"Review blocked: the owner must decide whether to preserve retries. " + "More technical context. ".repeat(20) + "The package was delivered and a payment receipt was received in the fixture."},{sender:"notifications@github.com"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage.queue).toBe("to_do");
});
it.each(["配達済み：商品", "注文済み：商品"])("recognizes Japanese transaction headings: %s", async subject => {
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"notification@shop.example",subject,text:"ご注文ありがとうございます。配送状況は注文履歴をご覧ください。"},{sender:"notification@shop.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage.queue).toBe("fyi");
});

it.each([
 ["Seminar announcement: economic history", "Dear all, please register by Friday if you wish to attend."],
 ["【Course Registration】Experimental research", "Dear students, if you wish to register, submit an application by Friday."],
 ["【開催案内】研究セミナー", "学生の皆様、ご興味のある方はご参加ください。申込締切は明日です。"],
 ["無料体験！", "Offer ends tomorrow. Activate a trial if interested. Unsubscribe."],
])("does not invent obligations for bulk optional announcements: %s",async(subject,text)=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"office@list.university.example",subject,text,listId:"events.example"},{sender:"office@list.university.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage).toMatchObject({queue:"fyi",action:"none",flags:[]});
 expect(result.triage.dueAt).toBeUndefined();
});
it.each([false, true])("uses recipient work context for a dated optional invitation (evidence mode: %s)", async useEvidence => {
  const event = {
    ...eventDefaults,
    from: "seminars@list.example.edu",
    subject: "11/17 12:30 – Joint urban studies seminar",
    receivedAt: "2026-11-12T00:00:00Z",
    text: "Faculty and graduate students are welcome to attend on November 17 at 12:30. No registration required.",
  };
  const modelResult: AgentEmailTriageResult = {
    ...model,
    reason: "The November 17 seminar is relevant to your urban studies work.",
    summary: "Joint urban studies seminar",
    suggestedAction: "Decide whether to attend before November 17.",
    workInvitation: { contextIndex: 0, contextQuote: "Urban studies", date: "2026-11-17", quote: "November 17 at 12:30" },
    assessment: { relationship: "general", consequence: "routine", next: "none", urgency: "low",
      resolution: "resolved", confidence: 0.98, independentOfMissingContext: true,
      evidence: [{ sourceId: "current", quote: "No registration required." }] },
  };
  const evidence = useEvidence ? {
    sources: [{ id: "current", kind: "current" as const, title: event.subject, text: event.text, receivedAt: event.receivedAt }],
    coverage: { current: "complete" as const, conversation: "complete" as const, attachments: "complete" as const, related: "unavailable" as const },
  } : undefined;
  const row = { sender: event.from } as EmailMessageTriageRow;
  const classify = (triage: AgentEmailTriageResult, context: string[], input: InboundEmailEvent = event) =>
    resolveAgentTriageWithServerPolicy("owner", triage, input, row, {} as SupabaseLike, evidence, context);
  const matched = await classify(modelResult, ["Urban studies faculty"]);
  expect(matched.triage).toMatchObject({ queue: "review", action: "none", priority: "medium", flags: [], reason: modelResult.reason });
  expect(matched.triage.dueAt).toBeUndefined();
  const unmatched = await classify(modelResult, ["Commercial photographer"]);
  expect(unmatched.triage.queue).toBe("fyi");
  for (const workInvitation of [
    { contextIndex: 1, contextQuote: "Urban studies", date: "2026-11-17", quote: "November 17 at 12:30" },
    { contextIndex: 0, contextQuote: "Urban studies", date: "2026-11-11", quote: "November 17 at 12:30" },
    { contextIndex: 0, contextQuote: "Urban studies", date: "2026-11-17", quote: "Registration closes November 17" },
  ]) {
    expect((await classify({ ...modelResult, workInvitation }, ["Urban studies faculty"])).triage.queue).toBe("fyi");
  }
  expect((await classify(modelResult, [])).triage.queue).toBe("fyi");
  expect((await classify(modelResult, ["Urban studies faculty"], { ...event, gmailLabels: ["SPAM"] })).triage.disposition).toBe("spam");
});

it.each([
 ["Seminar RSVP result", "Dear Applicant, you were selected. Complete the reply form or your participation will be canceled."],
 ["Seminar announcement", "All students must submit the mandatory form by Friday."],
 ["Course registration", "Your registration is accepted. You need to complete the required questionnaire."],
 ["Seminar invitation", "Please send your slides before your presentation."],
])("preserves committed or direct requests: %s",async(subject,text)=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"professor@university.example",subject,text,...(text.includes("slides")?{}:{listId:"events.example"})},{sender:"professor@university.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage.queue).toBe("to_do");
});

it("recognizes an app-store order receipt without inventing a task", async()=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"receipt@store.example",subject:"Your app-store Order Receipt",text:"Order receipt for your purchase. View order history."},{sender:"receipt@store.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage.queue).toBe("fyi");
});

it.each([
 ["Course Registration results", "Verify your enrollment results and pay any applicable fees."],
 ["秋学期科目登録について", "各自、必ず登録内容をご確認ください。"],
 ["ご利用中の割引価格の有効期限がまもなく切れます", "学生価格の更新お手続きをお願いします。"],
])("keeps enrollment and existing billing notices out of optional broadcasts: %s",async(subject,text)=>{
 const result=await resolveAgentTriageWithServerPolicy("owner",model,{...eventDefaults,from:"office@list.example",subject,text,listId:"notices.example"},{sender:"office@list.example"} as EmailMessageTriageRow,{} as SupabaseLike);
 expect(result.triage.queue).toBe("to_do");
});

it("keeps a bulk marketing newsletter in FYI even when its footer mentions orders and payment confirmation", async () => {
 const result = await resolveAgentTriageWithServerPolicy("owner", { ...model, queue: "fyi", action: "none", relevance: "generic_bulk" }, {
  ...eventDefaults,
  from: "flower@hanamura-flowers.co.jp",
  subject: "【いい夫婦の日】「ありがとう」をお花に込めて",
  text: "いい夫婦日フェア☆ フラワーギフトをご用意しました。【価格：税込 5,500円】 商品URLをご覧ください。 ご注文日から翌日以降のお届けです。 お支払い確認後にお手配いたします。 メールマガジンの配信停止をご希望の場合はこちら。",
  listUnsubscribe: "<https://hanamura-flowers.co.jp/unsubscribe>",
 }, { sender: "flower@hanamura-flowers.co.jp" } as EmailMessageTriageRow, {} as SupabaseLike);
 expect(result.triage).toMatchObject({ queue: "fyi", priority: "low", action: "none", flags: [] });
});

it("moves a routine GitHub CI failure to FYI instead of Needs action", async () => {
 const result = await resolveAgentTriageWithServerPolicy("owner", { ...model, queue: "review", action: "none" }, {
  ...eventDefaults,
  from: "notifications@github.com",
  subject: "[example-org/notewell] Run failed: CI - main (5f8b9d7)",
  text: "Run failed: CI. View the workflow run for details.",
  listId: "notewell.github.com",
 }, { sender: "notifications@github.com" } as EmailMessageTriageRow, {} as SupabaseLike);
 expect(result.triage).toMatchObject({ queue: "fyi", priority: "low", action: "none", flags: [] });
});

it("still surfaces a direct review request from GitHub", async () => {
 const result = await resolveAgentTriageWithServerPolicy("owner", model, {
  ...eventDefaults,
  from: "notifications@github.com",
  subject: "Re: gateway review (PR #123)",
  text: "Review requested from you. Please review the changes and decide whether to preserve retries.",
  listId: "notewell.github.com",
 }, { sender: "notifications@github.com" } as EmailMessageTriageRow, {} as SupabaseLike);
 expect(result.triage.queue).toBe("to_do");
});

it("keeps a genuine review request visible even when the same message reports a CI failure", async () => {
 const result = await resolveAgentTriageWithServerPolicy("owner", model, {
  ...eventDefaults,
  from: "notifications@github.com",
  subject: "Run failed: CI - main",
  text: "Run failed: CI. Please review the changes and fix the issue before merging.",
  listId: "notewell.github.com",
 }, { sender: "notifications@github.com" } as EmailMessageTriageRow, {} as SupabaseLike);
 expect(result.triage.queue).not.toBe("fyi");
});

it("does not demote a recipient-specific transaction exception", async () => {
 const result = await resolveAgentTriageWithServerPolicy("owner", model, {
  ...eventDefaults,
  from: "orders@shop.example",
  subject: "Payment failed for your order",
  text: "Payment failed. Confirmation number: A12345. Please update your payment method.",
  listUnsubscribe: "<https://shop.example/unsubscribe>",
 }, { sender: "orders@shop.example" } as EmailMessageTriageRow, {} as SupabaseLike);
 expect(result.triage.queue).toBe("to_do");
});

const calendarChanges = vi.hoisted(() => ({ load: vi.fn(), settings: vi.fn() }));
vi.mock("./updates-calendar-context", () => ({ loadUpdatesCalendarContext: calendarChanges.load }));
vi.mock("./calendar-gaps", () => ({ calendarGapSettings: calendarChanges.settings }));

afterEach(() => vi.useRealTimers());

it.each([false, true])("routes a saved calendar move to a proposal without requiring a reply (evidence mode: %s)", async (useEvidence) => {
  vi.setSystemTime(new Date("2026-12-03T14:20:00Z"));
  const subject = "Joint research gathering - Change of Date and Venue";
  const text = "Garden House is not available on December 18, so we have\ndecided to have lunch at East Hall instead, on Tuesday, December 15.\n\n- Seminar: 10:40 am - 11:30 am\n- Lunch: 11:45 am - 1:45 pm\n- Venue: East Hall (second floor)\n\nOtherwise, there is no need to reply!";
  const from = "organizer@university.example";
  const event = { ...eventDefaults, subject, text, from, receivedAt: "2026-12-03T14:20:00Z" };
  const current = currentTriageEvidence(event);
  const evidence = useEvidence ? { sources: current.sources, coverage: { current: current.coverage,
    conversation: "complete" as const, related: "unavailable" as const, attachments: "complete" as const } } : undefined;
  const routine: AgentEmailTriageResult = { ...model, queue: "fyi", action: "none", priority: "low", flags: [], dueAt: undefined,
    assessment: { relationship: "general", consequence: "routine", urgency: "low", resolution: "resolved", next: "none",
      confidence: .98, evidence: [{ sourceId: "current", quote: "there is no need to reply!" }] } };
  calendarChanges.settings.mockResolvedValue({ time_zone: "Asia/Tokyo", paused: false });
  calendarChanges.load.mockResolvedValue({ occurrences: [
    { title: "Joint research dinner", startsAt: "2026-12-18T12:00:00Z", allDay: true, location: "Garden House (proposed)" },
    { title: "Joint research meeting", startsAt: "2026-12-18T03:00:00Z", location: "Library" },
  ] });
  const actual = await resolveAgentTriageWithServerPolicy("owner", routine, event, { sender: from } as EmailMessageTriageRow,
    {} as SupabaseLike, evidence);
  expect(actual.triage).toMatchObject({ queue: "review", action: "none", priority: "medium", dueAt: undefined });
  expect(actual.guardReason).toBe(calendarMoveGuard);
  expect(actual.triage.suggestedAction).toBe("Review the calendar update proposal.");
  const mail: InboxMessageListItem = {
    id: "change", subject, sender: from, fromEmail: from, preview: text, cardPreview: text,
    receivedAt: event.receivedAt, workflowState: "suggestions", attachments: [], recipients: [],
    cardContentFlags: [], verificationMatched: false, recommendedAction: "create_work", urgencyReasons: [],
    managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: { ...actual.triage, labels: [], suggestedLabels: [], dismissedLabels: [],
      source: "system", userLockedFields: [], version: 1 },
  };
  expect(selectTodayEmailObligations([mail], new Date(event.receivedAt))).toEqual([]);

  const eq = vi.fn().mockReturnThis();
  const db = { from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq, limit: vi.fn().mockResolvedValue({ data: [
    { id: "existing-event", title: "Joint research dinner", starts_at: "2026-12-18T12:00:00Z", all_day: true, location: "Garden House (proposed)" },
  ] }) }) }) } as unknown as SupabaseLike;
  const built = await buildCalendarMoveProposal("owner", "change", event, db);
  expect(eq).toHaveBeenCalledWith("user_id", "owner");
  expect(built?.mutations).toMatchObject([{
    kind: "update_calendar_item", calendarItemId: "existing-event",
    patch: { title: "Joint research Lunch", startsAt: "2026-12-15T02:45:00.000Z", endsAt: "2026-12-15T04:45:00.000Z", allDay: false,
      location: "East Hall (second floor)" },
    evidence: [expect.stringContaining("December 18"), "- Lunch: 11:45 am - 1:45 pm", "- Venue: East Hall (second floor)"],
  }]);

  calendarChanges.load.mockResolvedValue({ occurrences: [{ title: "Joint research gathering", startsAt: "2026-12-15T09:00:00Z" }] });
  const updated = await resolveAgentTriageWithServerPolicy("owner", routine, event, { sender: from } as EmailMessageTriageRow,
    {} as SupabaseLike, evidence);
  expect(updated.triage.queue).toBe("review");

  calendarChanges.load.mockResolvedValueOnce({ occurrences: [
    { title: "Joint research dinner", startsAt: "2026-12-18T12:00:00Z", allDay: true, location: "Garden House (proposed)" },
    { title: "Joint research lunch", startsAt: "2026-12-18T10:00:00Z", location: "Garden House" },
  ] });
  const ambiguous = await resolveAgentTriageWithServerPolicy("owner", routine, event, { sender: from } as EmailMessageTriageRow,
    {} as SupabaseLike, evidence);
  expect(ambiguous.triage).toMatchObject({ queue: "review", action: "none" });

  calendarChanges.load.mockClear();
  const forwarded = { ...event, text: "Thanks for the update.\n\nOn Monday Organizer wrote:\n> " + text };
  const quoted = await resolveAgentTriageWithServerPolicy("owner", routine, forwarded, { sender: from } as EmailMessageTriageRow,
    {} as SupabaseLike);
  expect(quoted.triage.queue).toBe("fyi");
  expect(calendarChanges.load).not.toHaveBeenCalled();

  calendarChanges.settings.mockResolvedValueOnce({ time_zone: "Asia/Tokyo", paused: false,
    connected_preferences: { sources: ["email"] } });
  const disabled = await resolveAgentTriageWithServerPolicy("owner", routine, event, { sender: from } as EmailMessageTriageRow,
    {} as SupabaseLike, evidence);
  expect(disabled.triage.queue).toBe("fyi");
  expect(calendarChanges.load).not.toHaveBeenCalled();
});
