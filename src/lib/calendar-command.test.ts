import { expect, it } from "vitest";
import { isExplicitCalendarCommand, isAuthorizedCalendarContinuation } from "./calendar-command";
it.each([
  "can you add to each session to my calendar",
  "Could you please put these sessions in my calendar?",
  "Please add each session to my calendar",
  "I have submitted the form, just add to the calendar",
  "I already confirmed; please add it to my calendar",
  "Add this to my calendar, please",
])("accepts the user's direct calendar instruction: %s", message => {
  expect(isExplicitCalendarCommand(message)).toBe(true);
});
it.each([
  "Do not add this to my calendar",
  "Can you add this to my calendar? Not yet.",
  "Maybe add these to my calendar",
  "Should I add this to my calendar?",
  "How do I add this to my calendar?",
  "Can you tell me how to add this to my calendar?",
  "If I submitted the form, add it to my calendar",
  "The email says, add it to my calendar",
  "> Please add it to my calendar",
  "The email says:\nAdd this to my calendar",
  "Please draft a reply",
])("does not treat source text, questions or negation as authorization: %s", message => {
  expect(isExplicitCalendarCommand(message)).toBe(false);
});

it.each([
  "I am meeting with a friend called Seito tmr, put it in my calendar",
  "maybe just add as a whole day event cause I am not sure about the time yet",
  "Please add it as an all-day event",
])("accepts conversational calendar instructions: %s", message => {
  expect(isExplicitCalendarCommand(message)).toBe(true);
});
it.each([
  "Mina said she would add it to my calendar",
  "Maybe I should add an all-day event",
  "Do not add it as a whole day event",
  "The email says, put it in my calendar",
])("keeps reported or tentative actions unauthorized: %s", message => {
  expect(isExplicitCalendarCommand(message)).toBe(false);
});
const request={role:"user",body:"I am meeting with a friend called Seito tmr, put it in my calendar"};
const question={role:"assistant",body:"What time is the meeting with Seito tomorrow, November 8? I’ll add it once I have the time."};
it.each(["Make it all day please","All day, please","At 3 pm","Tomorrow at 3 pm","Yes, all day"])("keeps calendar authority when the user supplies missing timing: %s",message=>{
 expect(isAuthorizedCalendarContinuation(message,[question,request])).toBe(true);
});
it.each(["Do not add it","Maybe all day","The email says make it all day","Should I make it all day?"])("does not infer authority from an uncertain or reported follow-up: %s",message=>{
 expect(isAuthorizedCalendarContinuation(message,[question,request])).toBe(false);
});
it("does not carry authority across unrelated conversation or an assistant promise",()=>{
 expect(isAuthorizedCalendarContinuation("All day, please",[{role:"assistant",body:"Which day do you prefer?"},{role:"user",body:"What is on my calendar?"}])).toBe(false);
 expect(isAuthorizedCalendarContinuation("All day, please",[{role:"assistant",body:"I will add it."},request])).toBe(false);
});
it("retains the original instruction across date and time clarifications",()=>{
 const history=[{role:"assistant",body:"What time tomorrow?"},{role:"user",body:"Tomorrow"},{role:"assistant",body:"What date is the meeting?"},request];
 expect(isAuthorizedCalendarContinuation("All day, please",history)).toBe(true);
 expect(isAuthorizedCalendarContinuation("Set my alarm at 3 pm",[question,request])).toBe(false);
});

it("accepts explicit localized calendar instructions and rejects negations", () => {
 expect(isExplicitCalendarCommand("请把这条动态中的活动加入我的日历")).toBe(true);
 expect(isExplicitCalendarCommand("この予定をカレンダーに追加してください")).toBe(true);
 expect(isExplicitCalendarCommand("不要把它加入日历")).toBe(false);
 expect(isExplicitCalendarCommand("カレンダーに追加しないで")).toBe(false);
});

it("accepts a duration clarification only after this user's calendar request and the manager's question",()=>{
 expect(isAuthorizedCalendarContinuation("90 minutes",[{role:"assistant",body:"How long should I reserve?"},{role:"user",body:"Add it to my calendar"}])).toBe(true);
 expect(isAuthorizedCalendarContinuation("90 minutes",[{role:"assistant",body:"How long should I reserve?"},{role:"user",body:"What is the event?"}])).toBe(false);
});

it("accepts a natural yes to a calendar offer but never to an unrelated message",async()=>{
 const {acceptsUpdateCalendarAction}=await import("./calendar-command");
 expect(acceptsUpdateCalendarAction("Yes, please","Shall I add it to your calendar?")).toBe(true);
 expect(acceptsUpdateCalendarAction("Please add it","Shall I add it to your calendar?")).toBe(true);
 expect(acceptsUpdateCalendarAction("Yes","Your calendar is busy.")).toBe(false);
 expect(acceptsUpdateCalendarAction("Do not add it","Shall I add it to your calendar?")).toBe(false);
});

it("accepts a location clarification only after an authorized calendar question",()=>{
 const history=[{role:"assistant",body:"Saved as an all-day placeholder. Have you decided on a time or location?"},{role:"user",body:"Please put Seito tomorrow in my calendar"}];
 expect(isAuthorizedCalendarContinuation("At Café X",history)).toBe(true);
 expect(isAuthorizedCalendarContinuation("At Café X",[{role:"assistant",body:"Where should we meet?"},{role:"user",body:"What is a good cafe?"}])).toBe(false);
});