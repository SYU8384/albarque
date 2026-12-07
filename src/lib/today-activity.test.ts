import { describe, expect, it } from "vitest";
import type { ChatMessage, InboxMessageListItem, ReviewPacketSummary } from "./types";
import { calendarAlreadyContains, emailPrimaryAction, proposalFromAutomatedMail, proposalPrimaryAction, retainActivityProposal, selectTodayEmailObligations, updateFromAutomatedNotice, updatePrimaryAction } from "./today-activity";
function mail(
  queue: InboxMessageListItem["triage"]["queue"] = "needs_reply",
  recommendedAction: InboxMessageListItem["recommendedAction"] = "reply",
): InboxMessageListItem {
  return {
    id: "mail", fromEmail: "sender@example.invalid", sender: "Sender", recipients: [],
    subject: "Corrected form", preview: "", cardPreview: "", cardContentFlags: [],
    attachments: [], verificationMatched: false, workflowState: "suggestions",
    receivedAt: "2025-01-01T00:00:00Z", recommendedAction, urgencyReasons: [],
    managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: {
      queue, disposition: "inbox", suggestedAction: queue === "needs_reply" ? "Reply with the corrected form" : "Submit the corrected form",
      priority: "medium", flags: [], reason: "", summary: "", labels: [], suggestedLabels: [],
      dismissedLabels: [], source: "system", userLockedFields: [], version: 1,
    },
  };
}
const now=new Date(2026,10,11,12);
describe("primary Today actions",()=>{
 it("classifies persisted reply intent and draft review as Reply, never as a product proposal",()=>{
  expect(emailPrimaryAction(mail())).toBe("reply");
  expect(emailPrimaryAction({...mail("review","review"),replyState:"draft_ready"})).toBe("reply");
  expect(emailPrimaryAction(mail("to_do","create_work"))).toBe("task");
  expect(emailPrimaryAction(mail("fyi","none"))).toBeUndefined();
 });
 it("treats an 'If attending' follow-up as a notice unless someone is waiting on an answer",()=>{
  const withAction=(queue:InboxMessageListItem["triage"]["queue"],suggestedAction:string,extra:Partial<InboxMessageListItem["triage"]>={})=>{
   const base=mail(queue,queue==="needs_reply"?"reply":"create_work");
   return {...base,triage:{...base.triage,suggestedAction,...extra}};
  };
  expect(emailPrimaryAction(withAction("to_do","If attending, check the shared ride."))).toBeUndefined();
  expect(emailPrimaryAction(withAction("to_do","If you're planning to attend, bring a laptop."))).toBeUndefined();
  // Needs reply or a deadline means an answer is expected, so the condition does not hide it.
  expect(emailPrimaryAction(withAction("needs_reply","If attending, reply with your dietary restrictions."))).toBe("reply");
  expect(emailPrimaryAction(withAction("to_do","If attending, register for the dinner.",{dueAt:"2026-12-01"}))).toBe("task");
  // The "if you requested this" caution stays a notice.
  expect(emailPrimaryAction(withAction("needs_reply","If you requested this, no action is needed."))).toBeUndefined();
 });
 it("includes a clear request routed by fallback before an assessment is ready", () => {
  const task = mail("to_do", "create_work");
  const fallbackTask: InboxMessageListItem = {
    ...task,
    preview: "Please review the revised schedule by tomorrow.",
    triage: { ...task.triage, source: "fallback", suggestedAction: "Complete the requested action or turn it into a task." },
  };
  expect(emailPrimaryAction(fallbackTask)).toBe("task");
  expect(emailPrimaryAction({ ...fallbackTask, preview: "For your information." })).toBeUndefined();
  expect(emailPrimaryAction({ ...fallbackTask, workState: "applied" })).toBeUndefined();
 });
 it("shows mail whose AI review failed whatever its wording, but not mail still waiting for review", () => {
  const failed = (queue: InboxMessageListItem["triage"]["queue"], extra: Partial<InboxMessageListItem> = {}, reviewState: InboxMessageListItem["triage"]["reviewState"] = "delayed"): InboxMessageListItem => {
   const base = mail(queue, queue === "needs_reply" ? "reply" : "create_work");
   const suggestedAction = { needs_reply: "Draft or send a reply.", to_do: "Complete the requested action or turn it into a task.", review: "Review when you have context.", fyi: "Archive when done.", waiting: "" }[queue];
   return { ...base, preview: "Hi Sam, can you review the contract by Friday?", ...extra,
    triage: { ...base.triage, source: "fallback", reviewState, suggestedAction } };
  };
  // A greeting before the request, and Japanese phrasing, no longer hide it.
  expect(emailPrimaryAction(failed("needs_reply"))).toBe("reply");
  expect(emailPrimaryAction(failed("to_do", { preview: "田中です。契約書の確認をお願いできますか。" }))).toBe("task");
  // A failed review routed to Review is checked too; FYI stays in Inbox.
  expect(emailPrimaryAction(failed("review"))).toBe("task");
  expect(emailPrimaryAction(failed("fyi"))).toBeUndefined();
  // Finished work, a verification code and mail awaiting its first review stay out.
  expect(emailPrimaryAction(failed("to_do", { workState: "applied" }))).toBeUndefined();
  expect(emailPrimaryAction(failed("review", { verificationMatched: true }))).toBeUndefined();
  expect(emailPrimaryAction(failed("needs_reply", { preview: "Thanks for the update." }, "pending"))).toBeUndefined();
  expect(emailPrimaryAction(failed("needs_reply", { preview: "Thanks for the update." }, "not_required"))).toBeUndefined();
  // It keeps its Today row like any open request.
  const recent = { ...failed("review"), receivedAt: new Date(2026, 10, 11, 9).toISOString() };
  expect(selectTodayEmailObligations([recent], now)).toHaveLength(1);
 });
 it("keeps a thread in Today while an earlier request in it is still open, whatever the newest message says", () => {
  const recent = new Date(2026, 10, 11, 9).toISOString();
  const head = (queue: InboxMessageListItem["triage"]["queue"], openQueue?: "needs_reply" | "to_do"): InboxMessageListItem => ({
   ...mail(queue, "none"), receivedAt: recent, workflowState: openQueue ? "suggestions" : queue === "waiting" ? "waiting" : "fyi",
   triage: { ...mail(queue, "none").triage, suggestedAction: "No action needed.", priority: "low" },
   ...(openQueue ? { openRequest: { messageId: "earlier", queue: openQueue, subject: "Contract", sender: "Ana", receivedAt: "2026-11-10T09:00:00Z", suggestedAction: "Reply with the signed contract" } } : {}),
  });
  // A "thanks, looping in Ben" FYI reply does not close the request above it.
  expect(emailPrimaryAction(head("fyi", "needs_reply"))).toBe("reply");
  expect(emailPrimaryAction(head("waiting", "to_do"))).toBe("task");
  expect(selectTodayEmailObligations([head("fyi", "needs_reply")], now)).toHaveLength(1);
  // Without an open request the same FYI reply stays in Inbox.
  expect(emailPrimaryAction(head("fyi"))).toBeUndefined();
  expect(selectTodayEmailObligations([head("fyi")], now)).toHaveLength(0);
  // Archiving the thread still removes it.
  const archived = head("fyi", "needs_reply");
  expect(emailPrimaryAction({ ...archived, workflowState: "done", triage: { ...archived.triage, disposition: "archived" } })).toBeUndefined();
 });
 it("classifies action types independently of age and excludes FYI, completed and spam mail",()=>{
  expect(Boolean(emailPrimaryAction(mail()))).toBe(true);
  expect(Boolean(emailPrimaryAction(mail("to_do","create_work")))).toBe(true);
  expect(Boolean(emailPrimaryAction(mail("fyi","none")))).toBe(false);
  expect(Boolean(emailPrimaryAction({...mail(),workflowState:"done"}))).toBe(false);
  expect(Boolean(emailPrimaryAction({...mail(),triage:{...mail().triage,disposition:"spam"}}))).toBe(false);
  expect(Boolean(emailPrimaryAction({...mail("fyi","none"),receivedAt:new Date(2026,10,11,0).toISOString()}))).toBe(false);
 });
 it("excludes cosmetic changes, old gaps and unsupported conflicts",()=>{
  const message=(finding:unknown)=>({updateFinding:finding} as ChatMessage);
  expect(updatePrimaryAction(message({calendarComparison:{kind:"color"}}),[],now)).toBeUndefined();
  expect(updatePrimaryAction(message({calendarComparison:{events:[]}}),[],now)).toBeUndefined();
  expect(updatePrimaryAction({proactive:{highlight:{kind:"opportunity",replyAppropriate:true}}} as ChatMessage,[],now)).toBeUndefined();
  expect(proposalPrimaryAction({identityConflicts:[{field:"email"}]} as ReviewPacketSummary)).toBe("conflict");
  expect(proposalPrimaryAction({mutations:[{kind:"create_contact"}]} as ReviewPacketSummary)).toBe("proposal");
 });
});

it("drops same-day FYI, generic review and mail where the user is waiting",()=>{
 const receivedAt=now.toISOString();
 expect(Boolean(emailPrimaryAction({...mail("fyi","none"),receivedAt}))).toBe(false);
 expect(Boolean(emailPrimaryAction({...mail("review","review"),receivedAt}))).toBe(false);
 expect(Boolean(emailPrimaryAction({...mail(),workflowState:"waiting"}))).toBe(false);
 expect(Boolean(emailPrimaryAction({...mail(),replyState:"sent"}))).toBe(false);
});


it("keeps an upcoming event change but not an automatic optional to-do, stale event or already recorded occurrence",()=>{
 const proposal=(mutations:ReviewPacketSummary["mutations"])=>({status:"pending",source:{type:"email"},mutations} as ReviewPacketSummary);
 const event={id:"proposal-event",kind:"create_calendar_item",calendarItem:{title:"Research interview",startsAt:new Date(2026,10,12,12).toISOString()}};
 expect(retainActivityProposal(proposal([event]),now,false,[])).toBe(true);
 expect(retainActivityProposal(proposal([event]),now,false,[event.calendarItem])).toBe(false);
 expect(retainActivityProposal(proposal([{...event,calendarItem:{...event.calendarItem,startsAt:new Date(2026,10,10,12).toISOString()}}]),now,false,[])).toBe(false);
 expect(retainActivityProposal(proposal([{id:"optional",kind:"create_task",task:{title:"Decide whether to attend"}}]),now,false,[])).toBe(false);
 expect(retainActivityProposal({...proposal([{id:"task",kind:"create_task"}]),source:{type:"chat"}},now,false,[])).toBe(true);
});

it("keeps a recent pending proposal with no calendar date for a week, then lets it lapse",()=>{
 const at=(days:number)=>new Date(now.getTime()-days*86400000).toISOString();
 const proposal=(mutations:ReviewPacketSummary["mutations"],updatedAt:string)=>({status:"pending",source:{type:"email"},mutations,updatedAt} as ReviewPacketSummary);
 const project=[{id:"project",kind:"create_plan"}] as ReviewPacketSummary["mutations"];
 expect(retainActivityProposal(proposal(project,at(2)),now,false,[])).toBe(true);
 // An unsolicited contact needs a decision only when it is high priority or conflicts with an identity.
 const contact=[{id:"contact",kind:"create_contact"}] as ReviewPacketSummary["mutations"];
 expect(retainActivityProposal(proposal(contact,at(6)),now,false,[])).toBe(false);
 expect(retainActivityProposal({...proposal(contact,at(6)),priority:"high"},now,false,[])).toBe(true);
 expect(retainActivityProposal(proposal(project,at(9)),now,false,[])).toBe(false);
 expect(retainActivityProposal({...proposal(project,at(2)),status:"approved"},now,false,[])).toBe(false);
 // Standalone-task proposals stay out; their work shows through the source mail.
 expect(retainActivityProposal(proposal([{id:"task",kind:"create_task"}] as ReviewPacketSummary["mutations"],at(1)),now,false,[])).toBe(false);
});

it("keeps unsolicited notes and retired opportunities off Today unless asked for, pinned or pressing",()=>{
 const at=(days:number)=>new Date(now.getTime()-days*86400000).toISOString();
 const proposal=(mutations:ReviewPacketSummary["mutations"],extra:Partial<ReviewPacketSummary>={})=>({status:"pending",source:{type:"email"},mutations,updatedAt:at(1),...extra} as ReviewPacketSummary);
 const note=[{id:"note",kind:"create_note",title:"Canva Pro renewal"}] as ReviewPacketSummary["mutations"];
 const opportunity=[{id:"opp",kind:"create_opportunity",title:"Sakura Card payment"}] as ReviewPacketSummary["mutations"];
 expect(retainActivityProposal(proposal(note),now,false,[])).toBe(false);
 expect(retainActivityProposal(proposal(note,{priority:"medium"}),now,false,[])).toBe(false);
 expect(retainActivityProposal(proposal(note,{priority:"high"}),now,false,[])).toBe(true);
 expect(retainActivityProposal(proposal(note,{identityConflicts:[{}] as ReviewPacketSummary["identityConflicts"]}),now,false,[])).toBe(true);
 expect(retainActivityProposal(proposal(note),now,true,[])).toBe(true);
 expect(retainActivityProposal(proposal(note,{source:{type:"chat"}}),now,false,[])).toBe(true);
 // Opportunities are retired: even high priority does not earn a row, but an explicit ask still shows.
 expect(retainActivityProposal(proposal(opportunity,{priority:"high"}),now,false,[])).toBe(false);
 expect(retainActivityProposal(proposal(opportunity,{source:{type:"manual"}}),now,false,[])).toBe(true);
});

it("matches the connected interview by slot, name and venue despite title formatting",()=>{
 const candidate={title:"Hollin Research Associate interview",startsAt:"2026-11-12T13:30:00+09:00",location:"Room 918 (9th floor) of Building 3"};
 const saved={title:"Research Associate Interview - Hollin Faculty",startsAt:"2026-11-12T04:30:00Z",location:"Room 918, 9th floor, Building 3, Hollin University"};
 expect(calendarAlreadyContains([saved],candidate)).toBe(true);
 expect(calendarAlreadyContains([{...saved,location:"Room 917, Building 3"}],candidate)).toBe(false);
});

it("puts a repeated TA-hours obligation in Tasks and preserves a distinct reply on the same thread", () => {
  const base = { ...mail(), id: "first", accountId: "account", conversationHeadId: "thread",
    fromEmail: "office@example.invalid", subject: "TA time reports", receivedAt: now.toISOString() };
  const first = { ...base, triage: { ...base.triage,
    suggestedAction: "Open attendance system, input June TA hours, submit for professor approval" } };
  const duplicate = { ...base, id: "copy", subject: "Re: TA time reports", triage: { ...base.triage, queue: "to_do" as const,
    suggestedAction: "Submit TA working hours and request professor approval before July 31" } };
  const independent = { ...base, id: "reply", triage: { ...base.triage, suggestedAction: "Reply to confirm your seminar availability" } };
  const distinctPeriod = { ...duplicate, id: "later-cycle",
    receivedAt: new Date(now.getTime() + 8 * 86_400_000).toISOString(), isPinned: true };
  const selected = selectTodayEmailObligations([first, duplicate, independent, distinctPeriod], now);
  expect(selected.map(item => [item.id, emailPrimaryAction(item)])).toEqual([
    ["first", "task"], ["reply", "reply"], ["later-cycle", "task"],
  ]);
  expect(selectTodayEmailObligations([first, duplicate, independent], now, {
    done: { "email:first": true }, dismissed: {},
  }).map(item => item.id)).toEqual(["reply"]);
});

it("keeps concrete current actions and excludes generic or stale requests", () => {
  const base = { ...mail(), id: "base", subject: "Request", fromEmail: "sender@example.invalid", receivedAt: now.toISOString() };
  const low = { ...base, id: "low", triage: { ...base.triage, priority: "low" as const } };
  const placeholder = { ...base, id: "placeholder", triage: { ...base.triage, suggestedAction: "Draft or send a reply." } };
  const stale = { ...base, id: "stale", receivedAt: "2026-07-23T00:00:00Z" };
  const security = { ...base, id: "security", subject: "Account security", workflowState: "important" as const,
    triage: { ...base.triage, queue: "to_do" as const, flags: ["security" as const], suggestedAction: "Change the account password" } };
  const pendingDraft = { ...base, id: "draft", subject: "Unsent draft", replyState: "draft_ready" as const,
    triage: { ...base.triage, suggestedAction: "Draft or send a reply." } };
  // A new low-priority request is still shown; only one that has aged past two days drops out.
  const agedLow = { ...low, id: "aged-low", receivedAt: new Date(now.getTime() - 4 * 86400000).toISOString() };
  expect(selectTodayEmailObligations([low, agedLow, placeholder, stale, security, pendingDraft], now).map(item => item.id))
    .toEqual(["low", "security", "draft"]);
});

it("keeps company and system notices in Inbox unless they carry a deadline with a consequence", () => {
  const base = { ...mail("to_do", "create_work"), receivedAt: now.toISOString() };
  const person = { ...base, id: "person" };
  const verification = { ...base, id: "verify", fromEmail: "no-reply@sakura.example", subject: "Passkey registered",
    triage: { ...base.triage, priority: "high" as const, flags: ["security" as const], suggestedAction: "Check the device" } };
  const notice = { ...base, id: "notice", fromEmail: "news@muji.example", subject: "Exposure notice",
    triage: { ...base.triage, suggestedAction: "Change the account password" } };
  const dated = { ...base, id: "dated", fromEmail: "info@myna.example", subject: "Application deadline",
    triage: { ...base.triage, dueAt: new Date(now.getTime() + 3 * 86400000).toISOString(), flags: ["deadline" as const], suggestedAction: "Submit the application" } };
  const datedLow = { ...dated, id: "dated-low", subject: "Survey closes", triage: { ...dated.triage, priority: "low" as const } };
  const bulk = { ...base, id: "bulk", fromEmail: "team@shop.example", listUnsubscribe: "<mailto:u@shop.example>", subject: "Review your order" };
  const pinned = { ...notice, id: "pinned", subject: "Pinned notice", isPinned: true };
  expect(selectTodayEmailObligations([person, verification, notice, dated, datedLow, bulk, pinned], now).map(item => item.id).sort())
    .toEqual(["dated", "person", "pinned"]);
});

it("shows list mail only when it asks for a reply or has a deadline", () => {
  const base = { ...mail("to_do", "create_work"), fromEmail: "professor@lab.example", listId: "<lab.lists.example>", receivedAt: now.toISOString() };
  const announcement = { ...base, id: "announce", subject: "Lab news" };
  const ask = { ...mail(), fromEmail: "professor@lab.example", listId: "<lab.lists.example>", receivedAt: now.toISOString(), id: "ask", subject: "Who can present?" };
  const due = { ...base, id: "due", subject: "Submit slides", triage: { ...base.triage, dueAt: new Date(now.getTime() + 86400000).toISOString() } };
  expect(selectTodayEmailObligations([announcement, ask, due], now).map(item => item.id).sort()).toEqual(["ask", "due"]);
});

it("does not let high priority lift a proposal from a system sender onto Today", () => {
  const packet = (sender: string) => ({ status: "pending", source: { type: "email", email: { id: "e", sender, subject: "s", summary: "", preview: "", receivedAt: now.toISOString() } },
    priority: "high", updatedAt: now.toISOString(), mutations: [{ id: "n", kind: "create_note" }] } as ReviewPacketSummary);
  expect(retainActivityProposal(packet("Sakura <no-reply@sakura.example>"), now, false, [])).toBe(false);
  expect(retainActivityProposal(packet("Morita <morita@uni.example>"), now, false, [])).toBe(true);
  expect(proposalFromAutomatedMail(packet("no-reply@bank.example"))).toBe(true);
  expect(proposalFromAutomatedMail(packet("info@venue.example"))).toBe(false);
});

it("recognizes Updates drawn from security alerts or system senders", () => {
  const update = (proactive: Partial<NonNullable<ChatMessage["proactive"]>>) => ({ id: "u", role: "assistant", content: "", proactive } as unknown as ChatMessage);
  expect(updateFromAutomatedNotice(update({ sender: "Sakura <no-reply@sakura.example>" }))).toBe(true);
  expect(updateFromAutomatedNotice(update({ sender: "Morita <morita@uni.example>", highlight: { topic: "security" } as never }))).toBe(true);
  expect(updateFromAutomatedNotice(update({ sender: "Morita <morita@uni.example>" }))).toBe(false);
  expect(updateFromAutomatedNotice({ id: "plain", role: "assistant", body: "" } as unknown as ChatMessage)).toBe(false);
});

it("retains an unresolved medium-priority reply request beyond two days while respecting dismissal and aging",()=>{
 const request={...mail(),receivedAt:new Date(now.getTime()-4*86400000).toISOString()};
 expect(selectTodayEmailObligations([request],now)).toEqual([request]);
 expect(selectTodayEmailObligations([request],now,{done:{},dismissed:{"email:mail":true}})).toEqual([]);
 expect(selectTodayEmailObligations([{...request,replyState:"sent"}],now)).toEqual([]);
 expect(selectTodayEmailObligations([{...request,receivedAt:new Date(now.getTime()-20*86400000).toISOString()}],now)).toEqual([]);
});

it("keeps an unresolved to-do request visible through its quiet window, like a reply request",()=>{
 const request={...mail("to_do","create_work"),receivedAt:new Date(now.getTime()-4*86400000).toISOString()};
 expect(selectTodayEmailObligations([request],now)).toEqual([request]);
 expect(selectTodayEmailObligations([{...request,triage:{...request.triage,priority:"low" as const}}],now)).toEqual([]);
 expect(selectTodayEmailObligations([{...request,workState:"applied"}],now)).toEqual([]);
 expect(selectTodayEmailObligations([{...request,receivedAt:new Date(now.getTime()-20*86400000).toISOString()}],now)).toEqual([]);
});

it("shows a repeated request that arrives after the earlier one was marked done or dismissed",()=>{
 const base={...mail(),accountId:"account",conversationHeadId:"thread",triage:{...mail().triage,suggestedAction:"Reply with the signed consent form"}};
 const first={...base,id:"first",receivedAt:new Date(now.getTime()-2*86400000).toISOString()};
 const reminder={...base,id:"reminder",subject:"Re: Corrected form",receivedAt:new Date(now.getTime()-3600000).toISOString()};
 const settledAt=new Date(now.getTime()-86400000).toISOString();
 const done={done:{"email:first":{key:"email:first",card:"mail" as const,title:"",completedAt:settledAt}},dismissed:{}};
 const dismissed={done:{},dismissed:{"email:first":{key:"email:first",card:"mail" as const,title:"",dismissedAt:settledAt}}};
 expect(selectTodayEmailObligations([first,reminder],now,done).map(item=>item.id)).toEqual(["reminder"]);
 expect(selectTodayEmailObligations([first,reminder],now,dismissed).map(item=>item.id)).toEqual(["reminder"]);
 // Settled after both arrived: the decision covers the reminder too.
 const later={done:{"email:first":{key:"email:first",card:"mail" as const,title:"",completedAt:now.toISOString()}},dismissed:{}};
 expect(selectTodayEmailObligations([first,reminder],now,later)).toEqual([]);
 // A saved decision without a time keeps covering the whole request.
 expect(selectTodayEmailObligations([first,reminder],now,{done:{"email:first":true},dismissed:{}})).toEqual([]);
});

describe("expired one-time windows", () => {
 const task = mail("to_do", "create_work");
 const at = (hours: number) => new Date(now.getTime() + hours * 3600000).toISOString();
 const link = (suggestedAction: string, dueAt: string): InboxMessageListItem => ({ ...task, id: "link",
   receivedAt: at(-30), triage: { ...task.triage, suggestedAction, dueAt } });
 it("drops a confirmation link or code once it has expired", () => {
  expect(selectTodayEmailObligations([link("If you made this reservation, use the confirmation link before it expires.", at(-20))], now)).toEqual([]);
  expect(selectTodayEmailObligations([link("Enter the verification code before it expires.", at(-1))], now)).toEqual([]);
 });
 it("keeps it before expiry, keeps other overdue work, and keeps a pinned link", () => {
  expect(selectTodayEmailObligations([link("If you made this reservation, use the confirmation link before it expires.", at(5))], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([link("Submit work hours and request same-day approval.", at(-20))], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([{ ...link("Use the confirmation link before it expires.", at(-20)), isPinned: true }], now)).toHaveLength(1);
 });
});

describe("settled or already-past email work", () => {
 const task = mail("to_do", "create_work");
 const at = (days: number) => new Date(now.getTime() + days * 86400000).toISOString();
 const item = (patch: Partial<InboxMessageListItem>, suggestedAction: string): InboxMessageListItem =>
   ({ ...task, receivedAt: at(-1), ...patch, triage: { ...task.triage, suggestedAction } });
 it("does not ask to pay an invoice sent for your records", () => {
  const receipt = item({ subject: "GitHub Invoice INV166803834", preview: "For your records Please find attached an invoice for your recent GitHub purchase." }, "Review the attached invoice and pay any outstanding amount.");
  expect(emailPrimaryAction(receipt)).toBeUndefined();
  expect(emailPrimaryAction({ ...receipt, preview: "Your invoice is due. Please pay by Friday." })).toBe("task");
 });
 it("drops preparation for an event whose subject date has passed", () => {
  const seminar = item({ subject: "Re: Joint Seminar Nov 7, Slides - Arthur", receivedAt: at(-4) }, "Review the slides and survey materials; prepare feedback for the seminar.");
  expect(selectTodayEmailObligations([seminar], now)).toEqual([]);
  expect(selectTodayEmailObligations([{ ...seminar, subject: "Re: Joint Seminar Nov 12, Slides" }], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([{ ...seminar, subject: "Re: Joint Seminar 11/7 Slides" }], now)).toEqual([]);
  expect(selectTodayEmailObligations([{ ...seminar, subject: "Report for Nov 7" , triage: { ...seminar.triage, suggestedAction: "Submit the Nov 7 report." } }], now)).toHaveLength(1);
 });
 it("shows one obligation for repeated notices about the same bracketed topic", () => {
  const first = item({ id: "rejected", fromEmail: "notice@myna.example", subject: "「国民年金保険料学生…」の申請を送信できませんでした。", receivedAt: at(-9), isPinned: true }, "Log in to MyNa Portal and check the application details under “やること.”");
  const later = item({ id: "notice", fromEmail: "notice@myna.example", subject: "「国民年金保険料学生…」の申請で新しい連絡が届いています。", receivedAt: at(-2) }, "Log in to MyNa Portal and check the notice under “やること”.");
  expect(selectTodayEmailObligations([later, first], now).map(mail => mail.id)).toEqual(["rejected"]);
  const other = { ...later, id: "other", subject: "「住民税の申告」の申請で新しい連絡が届いています。" };
  expect(selectTodayEmailObligations([other, first], now).map(mail => mail.id).sort()).toEqual(["other", "rejected"]);
 });
});

describe("same-day update steps", () => {
 const message = (actionBy?: string) => ({ id: "update", updateFinding: { sources: [], importance: actionBy ? { category: "commitment", consequence: "Pickup by 1 p.m.", evidence: "集荷希望日時：11/11 13時まで", actionBy } : undefined } } as unknown as ChatMessage);
 it("shows an update whose action-by time is later today as a task", () => {
  expect(updatePrimaryAction(message(new Date(2026, 10, 11, 13).toISOString()), [], now)).toBe("task");
 });
 it("leaves passed, later-day and undated steps alone", () => {
  expect(updatePrimaryAction(message(new Date(2026, 10, 11, 9).toISOString()), [], now)).toBeUndefined();
  expect(updatePrimaryAction(message(new Date(2026, 10, 12, 13).toISOString()), [], now)).toBeUndefined();
  expect(updatePrimaryAction(message(), [], now)).toBeUndefined();
 });
});

describe("requests that are not worth a Today row", () => {
 const task = mail("to_do", "create_work");
 const at = (days: number) => new Date(now.getTime() + days * 86400000).toISOString();
 const item = (suggestedAction: string, patch: Partial<InboxMessageListItem> = {}, triage: Partial<InboxMessageListItem["triage"]> = {}): InboxMessageListItem =>
   ({ ...task, receivedAt: at(-1), ...patch, triage: { ...task.triage, suggestedAction, ...triage } });
 it.each([
  "Review the invoice and pay any amount owed.",
  "Check the billing account and update payment information if needed.",
  "Verify the address if you initiated this account change.",
  "Try the password-entry steps; request a reset if login still fails.",
  "Open the linked instructions and check what applies to your work-entry process.",
  "期限を確認し、必要なら所定様式で管理者へ報告",
 ])("leaves an only-if-needed notice in Inbox: %s", action => {
  expect(selectTodayEmailObligations([item(action)], now)).toEqual([]);
 });
 it("keeps a conditional request that is dated, urgent, flagged or pinned", () => {
  const action = "Check the billing account and update payment information if needed.";
  expect(selectTodayEmailObligations([item(action, {}, { dueAt: at(3) })], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([item(action, {}, { priority: "high" })], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([item(action, {}, { flags: ["security"] })], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([item(action, { isPinned: true })], now)).toHaveLength(1);
 });
 it("keeps an unconditional request", () => {
  expect(selectTodayEmailObligations([item("Resubmit with a student ID attachment, or ask your office to apply.")], now)).toHaveLength(1);
 });
 it("lets undated work leave after five quiet days, while a reply request and urgent work stay a week", () => {
  const action = "Open the university link and confirm the certificate.";
  expect(selectTodayEmailObligations([item(action, { receivedAt: at(-4) })], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([item(action, { receivedAt: at(-6) })], now)).toEqual([]);
  expect(selectTodayEmailObligations([item(action, { receivedAt: at(-6) }, { priority: "high" })], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([{ ...mail(), receivedAt: at(-6) }], now)).toHaveLength(1);
  expect(selectTodayEmailObligations([{ ...mail(), receivedAt: at(-8) }], now)).toEqual([]);
 });
 it("drops routine scheduled billing notices, 'if you still want' clinic reminders, and past-event slide reviews while keeping real deadlines", () => {
  const kumoCard: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "pocket-card",
   fromEmail: "announce@ctr.kumo-card.co.jp",
   receivedAt: "2026-11-24T00:00:00Z",
   subject: "【重要】〔2026年12月分〕ご利用明細確定のお知らせ",
   triage: { ...mail("to_do", "create_work").triage, dueAt: "2026-11-30T15:00:00Z", flags: ["deadline"], suggestedAction: "Review the statement and ensure payment is covered by December 1." },
  };
  const hoshiAutoDebit: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "hoshi-debit",
   fromEmail: "hoshicard-info@mail.hoshi-card.co.jp",
   gmailLabels: ["CATEGORY_UPDATES"],
   receivedAt: "2026-11-25T05:19:39Z",
   subject: "\uFEFF【ご確認ください】お引き落としは11月27日（金）です",
   triage: { ...mail("to_do", "create_work").triage, dueAt: "2026-11-26T14:59:00Z", suggestedAction: "Check the bill and payment account by November 26." },
  };
  const hoshiKyc: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "hoshi-kyc",
   fromEmail: "hoshicard-info@mail.hoshi-card.co.jp",
   gmailLabels: ["CATEGORY_UPDATES"],
   receivedAt: "2026-11-24T00:00:00Z",
   subject: "【重要・再通知：12月8日(火)まで】お客様情報の確認・更新のお願い（ホシカード）",
   triage: { ...mail("to_do", "create_work").triage, dueAt: "2026-12-08T14:59:59Z", flags: ["security", "deadline"], suggestedAction: "Review and confirm your information through the official app or website." },
  };
  const raDeadline: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "ra-deadline",
   fromEmail: "lab-grants02@list.hollin.jp",
   receivedAt: "2026-11-24T07:58:57Z",
   subject: "Important (Deadline: November 27): Regarding Approval of November Work Hours",
   triage: { ...mail("to_do", "create_work").triage, dueAt: "2026-11-27T00:00:00Z", flags: ["deadline"], suggestedAction: "If eligible, enter November work hours or approve them by November 27." },
  };
  const clinic: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "clinic",
   fromEmail: "yoyaku@tanuki-clinic.example.com",
   receivedAt: "2026-11-24T00:25:38Z",
   subject: "あおば皮ふクリニックより",
   triage: { ...mail("to_do", "create_work").triage, suggestedAction: "If you still want an appointment, call the clinic during reception hours." },
  };
  const pastSlides: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "slides",
   fromEmail: "k.noguchi@marlow.jp",
   receivedAt: "2026-11-24T00:36:35Z",
   subject: "Joint Seminar Nov 24 Slides",
   triage: { ...mail("to_do", "create_work").triage, priority: "high", suggestedAction: "Review the slides and share comments or suggestions." },
  };
  const failedAutoDebit: InboxMessageListItem = {
   ...mail("to_do", "create_work"),
   id: "failed-debit",
   fromEmail: "hoshicard-info@mail.hoshi-card.co.jp",
   gmailLabels: ["CATEGORY_UPDATES"],
   receivedAt: "2026-11-25T05:19:39Z",
   subject: "お引き落としのお知らせ",
   preview: "残高不足のためお引き落としができませんでした。お支払いください。",
   triage: { ...mail("to_do", "create_work").triage, dueAt: "2026-11-28T14:59:00Z", suggestedAction: "Check the bill and payment account." },
  };
  const checkNow = new Date(2026, 10, 26, 12);
  expect(selectTodayEmailObligations([kumoCard, hoshiAutoDebit, failedAutoDebit, hoshiKyc, raDeadline, clinic, pastSlides], checkNow).map(m => m.id)).toEqual(["failed-debit", "hoshi-kyc", "ra-deadline"]);
 });
});
