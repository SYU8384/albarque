import { expect, it } from "vitest";
import { todayChangeUpdates, todayEmailAction, todayMailDuplicatesWork, todayTaskIsCurrent } from "./today-sections";
import type { ChatMessage, InboxMessageListItem, WorkspaceTask } from "./types";
const mail = { id: "email-1", subject: "Billing notice", triage: { suggestedAction: "Check billing" }, deliveryCopies: [{ id: "copy" }] } as InboxMessageListItem;
const task = { id: "task", title: "Check billing", status: "open", updatedAt: "2026-11-08" } as WorkspaceTask;
const now = new Date(2026, 10, 8, 12);
it("leads with the saved action and does not manufacture one from an email subject", () => {
  expect(todayEmailAction(mail)).toBe("Check billing");
  expect(todayEmailAction({ ...mail, triage: { ...mail.triage, suggestedAction: "" } })).toBe("");
});
it("matches both source and action, including delivery copies, without merging different requests", () => {
  expect(todayMailDuplicatesWork(mail, [{ title: "**Check billing**", emailIds: ["copy"] }])).toBe(true);
  expect(todayMailDuplicatesWork(mail, [{ title: "Check billing", emailIds: ["unrelated"] }])).toBe(false);
  expect(todayMailDuplicatesWork(mail, [{ title: "Export your data", emailIds: ["email-1"] }])).toBe(false);
});
it("leaves future work out of now, retaining today's, undated and in-progress work", () => {
  expect(todayTaskIsCurrent(task, now)).toBe(true);
  expect(todayTaskIsCurrent({ ...task, deadlineDate: "2026-11-08" }, now)).toBe(true);
  expect(todayTaskIsCurrent({ ...task, deadlineDate: "2026-11-09" }, now)).toBe(true);
  expect(todayTaskIsCurrent({ ...task, scheduledStartAt: "2026-11-09" }, now)).toBe(false);
  expect(todayTaskIsCurrent({ ...task, scheduledStartAt: "2026-11-12T09:00:00Z", dueAt: "2026-11-01" }, now)).toBe(false);
  expect(todayTaskIsCurrent({ ...task, status: "in_progress", deadlineDate: "2026-11-12" }, now)).toBe(true);
  expect(todayTaskIsCurrent({ ...task, status: "done" }, now)).toBe(false);
});
it("curates only the preview and keeps distinct developments from the same source", () => {
  const attention = { id: "attention", role: "assistant", body: "", createdAt: new Date(2026, 10, 9, 12).toISOString(), proactive: { sourceMessageId: "email-1", highlight: { kind: "attention", summary: "Please check billing" } } } as ChatMessage;
  const change = { ...attention, id: "change", proactive: { ...attention.proactive!, highlight: { ...attention.proactive!.highlight!, kind: "development" as const, summary: "The billing deadline moved to Friday" } } };
  const duplicate = { ...change, id: "duplicate", proactive: { ...change.proactive, highlight: { ...change.proactive.highlight, summary: "Check billing" } } };
  const input = [attention, change, duplicate];
  expect(todayChangeUpdates(input, [{ title: "Check billing", emailIds: ["email-1"] }], [], new Date(2026, 10, 9, 12)).map(x => x.id)).toEqual(["change"]);
  expect(input).toHaveLength(3);
  expect(todayChangeUpdates([duplicate], [{ title: "Check billing", emailIds: ["unrelated"] }], [], new Date(2026, 10, 9, 12))).toEqual([duplicate]);
  const digest = { ...attention, proactive: { ...attention.proactive!, highlight: { ...attention.proactive!.highlight!, evidence: [{ messageId: "other-email", quote: "Another outstanding request" }] } } };
  expect(todayChangeUpdates([digest], [{ title: "Check billing", emailIds: ["email-1"] }], ["attention"], new Date(2026, 10, 9, 12))).toEqual([digest]);
  expect(todayChangeUpdates([attention], [], [], new Date(2026, 10, 9, 12))).toEqual([attention]);
  expect(todayChangeUpdates([attention], [], ["attention"], new Date(2026, 10, 9, 12))).toEqual([]);
});

it("shows every distinct situation today newest-first, without promoting older urgent changes", () => {
  const messages = Array.from({ length: 6 }, (_, i) => ({
    id: String(i), role: "assistant", body: "", createdAt: new Date(2026, 10, 9, 10, i).toISOString(),
    updateFinding: { id: String(i), summary: "Project deadline changed " + i, significance: "Your project plan is affected", nextStep: "", urgent: i === 0,
      importance: { category: "project", consequence: "Your project plan is affected", evidence: "Project deadline changed", situationKey: i === 4 ? "s-5" : "s-" + i },
      sources: [] },
  })) as ChatMessage[];
  const routine = { ...messages[5], id: "routine", createdAt: "2026-11-10", updateFinding: { ...messages[5].updateFinding!, summary: "Stripe says an account was created. Please verify your email." } };
  const result = todayChangeUpdates([routine, ...messages], [], [], new Date(2026, 10, 9, 12));
  expect(result.map(item => item.id)).toEqual(["5", "3", "2", "1", "0"]);
  expect(messages).toHaveLength(6);
  expect(todayChangeUpdates([{ ...messages[0], updateFinding: { ...messages[0].updateFinding!, dismissed: true } }], [], [], new Date(2026, 10, 9, 12))).toEqual([]);
});

it("keeps source news visible before and after its shared action is handled",()=>{
 const now=new Date("2026-11-09T12:00:00Z");
 const message={id:"news",role:"assistant",body:"Review event",createdAt:now.toISOString(),calendarGap:{sourceId:"email",sourceVersion:"v1",event:{title:"Club",startsAt:"2026-11-10T06:00:00Z",location:"Lounge",timeZone:"Asia/Tokyo"}}} as import("./types").ChatMessage;
 const work=[{title:"Review event",emailIds:["email"]}];
 for(const state of ["review","saved","dismissed"] as const){
  expect(todayChangeUpdates([message],work,[],now,[{id:"action",proposalId:"p",title:"Club",kind:"calendar",state,sourceIds:["email"]}])).toEqual([message]);
 }
});

it("retains a personal request only while its cited email still has an active action",()=>{
 const current=new Date(2026,10,9,12);
 const item={id:"personal",role:"assistant",body:"A colleague requests feedback.",createdAt:new Date(2026,10,7,12).toISOString(),
  updateFinding:{id:"f",summary:"A colleague requests feedback.",significance:"Review the request.",nextStep:"Reply if appropriate.",urgent:false,
   importance:{category:"personal_request",consequence:"Review feedback request",evidence:"Please review this questionnaire"},
   sources:[{id:"mail",type:"email",version:"v",title:"Request",body:"Please review this questionnaire",quotes:["Please review this questionnaire"],links:[]}]}} as ChatMessage;
 expect(todayChangeUpdates([item],[{title:"Reply to the request",emailIds:["mail"]}],[],current)).toEqual([item]);
 expect(todayChangeUpdates([item],[],[],current)).toEqual([]);
 expect(todayChangeUpdates([{...item,updateFinding:{...item.updateFinding!,dismissed:true}}],[{title:"Reply",emailIds:["mail"]}],[],current)).toEqual([]);
});
