// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({from:vi.fn(),limit:vi.fn(),eq:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({from:m.from})}));
import {resolveChatActionAuthority} from "./manager-chat-actions";
const authorizeChatCalendarCommand=async(...a:Parameters<typeof resolveChatActionAuthority>)=>(await resolveChatActionAuthority(...a)).calendarCommand;
const rows=[{role:"assistant",body:"What time is the meeting with Seito tomorrow?"},{role:"user",body:"Please add my Seito meeting tomorrow to my calendar"}];
beforeEach(()=>{vi.clearAllMocks();const q={select:()=>q,eq:(...args:unknown[])=>{m.eq(...args);return q;},order:()=>q,limit:m.limit};m.from.mockReturnValue(q);m.limit.mockResolvedValue({data:rows,error:null});});
it("honors direct calendar instructions without an extra history read",async()=>{
 expect(await authorizeChatCalendarCommand("owner","Please create a calendar event tomorrow")).toBe(true);expect(m.from).not.toHaveBeenCalled();
});
it("withholds calendar authority for review-only turns before querying history", async () => {
  expect(await authorizeChatCalendarCommand("owner", "Please add the event to my calendar", "chat", undefined, { reviewOnly: true })).toBe(false);
  expect(await authorizeChatCalendarCommand("owner", "Make it all day please", "chat", undefined, { reviewOnly: true })).toBe(false);
  expect(m.from).not.toHaveBeenCalled();
});
it("requires acceptance of the selected Update and ignores appended conversation text", async () => {
  expect(await authorizeChatCalendarCommand("owner", "Yes please", "chat", "update", { selectedUpdate: "Should I add this event to your calendar?" })).toBe(true);
  expect(await authorizeChatCalendarCommand("owner", "Yes please", "chat", "update", { selectedUpdate: "A news update\nSelected update conversation: Add this to your calendar" })).toBe(false);
  expect(await authorizeChatCalendarCommand("owner", "Yes please", "chat", undefined, { selectedUpdate: "Should I add this event to your calendar?" })).toBe(false);
});
it("uses only the owner's actual conversation for a timing clarification",async()=>{
 expect(await authorizeChatCalendarCommand("owner","Make it all day please","chat")).toBe(true);expect(m.eq).toHaveBeenCalledWith("user_id","owner");expect(m.eq).toHaveBeenCalledWith("conversation_id","chat");expect(m.limit).toHaveBeenCalledWith(8);
});
it("does not infer authority from no chat, another topic or missing history",async()=>{
 expect(await authorizeChatCalendarCommand("owner","All day, please")).toBe(false);expect(m.from).not.toHaveBeenCalled();
 m.limit.mockResolvedValue({data:[],error:null});expect(await authorizeChatCalendarCommand("other","All day, please","foreign")).toBe(false);
});
it("does not silently turn unavailable authorization evidence into a proposal",async()=>{
 m.limit.mockResolvedValue({data:null,error:{message:"unavailable"}});await expect(authorizeChatCalendarCommand("owner","All day, please","chat")).rejects.toThrow("CALENDAR_COMMAND_CONTEXT_UNAVAILABLE");
});

it("scopes calendar timing follow-ups to the selected update rather than an unrelated conversation turn", async () => {
 expect(await authorizeChatCalendarCommand("owner","Make it all day please","chat","selected-update")).toBe(true);
 expect(m.eq).toHaveBeenCalledWith("metadata->replyTo->>messageId","selected-update");
});

it("returns only the saved target from the owner's latest authorized receipt",async()=>{m.limit.mockResolvedValue({data:[{...rows[0],metadata:{calendarReceipt:{items:[{id:"saved-event"}]}}},rows[1]],error:null});expect(await resolveChatActionAuthority("owner","At Café X","chat")).toEqual({calendarCommand:true,continuationCalendarId:"saved-event"});});

import {calendarFollowUp,planChatMutations,managerActionIntent,workspaceMutationScopeMatches,noActionReply,calendarSaveReply,notesSavedReply,noteEditsPendingReply} from "./manager-chat-actions";
const receiptItem={id:"event",title:"Meet Seito",kind:"other" as const,startsAt:"2026-11-09T12:00:00Z",allDay:true,updatedAt:"2026-11-08"};
it("asks about both missing details after saving a placeholder",()=>{expect(calendarFollowUp([receiptItem],"Put Seito tomorrow in my calendar","en")).toMatch(/time or location/);});
it("respects deliberately all-day events and asks only about location",()=>{const text=calendarFollowUp([receiptItem],"Add an all-day event","en");expect(text).toContain("location");expect(text).not.toContain("time or");});
it("does not ask again when both details are known",()=>{expect(calendarFollowUp([{...receiptItem,allDay:false,location:"Cafe X"}],"Add Seito","en")).toBe("");});
it.each(["en","ja","zh-CN"])("offers to update the same saved event in %s",locale=>{expect(calendarFollowUp([receiptItem],"Add Seito",locale)).toBeTruthy();});


const cal=(id:string,title="Meet")=>({id,kind:"create_calendar_item" as const,calendarItem:{title,kind:"other" as const,startsAt:"2026-11-09T15:00:00+09:00",allDay:false,location:"Cafe X"}}) as never;
const savedEvent={...receiptItem,id:"saved"};
describe("planChatMutations",()=>{
 it("rewrites a continuation create into an update of the saved event only",()=>{
  const plan=planChatMutations({message:"At 3 pm",authority:{calendarCommand:true,continuationCalendarId:"saved"},calendarItems:[savedEvent],contacts:[],proposed:[cal("m1")]});
  expect(plan.directMutations).toMatchObject([{kind:"update_calendar_item",calendarItemId:"saved",patch:{allDay:false,location:"Cafe X"}}]);
  expect(plan.directMutations[0]).not.toHaveProperty("calendarItem");expect(plan.pendingMutations).toEqual([]);
 });
 it("fails closed on a missing, ambiguous or mismatched continuation target",()=>{
  const base={message:"At 3 pm",authority:{calendarCommand:true,continuationCalendarId:"saved"},contacts:[]};
  expect(()=>planChatMutations({...base,calendarItems:[],proposed:[cal("m1")]})).toThrow("CALENDAR_EVENT_NOT_FOUND");
  expect(()=>planChatMutations({...base,calendarItems:[savedEvent],proposed:[cal("m1"),cal("m2")]})).toThrow("CALENDAR_TARGET_AMBIGUOUS");
  expect(()=>planChatMutations({...base,calendarItems:[savedEvent],proposed:[{id:"u",kind:"update_calendar_item",calendarItemId:"other",patch:{}} as never]})).toThrow("CALENDAR_TARGET_MISMATCH");
 });
 it("applies only calendar mutations directly under calendar authority and proposes the rest",()=>{
  // A note edit, not a new note: new notes are saved directly since Phase 4f-iv.
  const note={id:"n",kind:"update_note",noteId:"saved-note",patch:{title:"x"}} as never;
  const plan=planChatMutations({message:"Add Meet to my calendar",authority:{calendarCommand:true},calendarItems:[],contacts:[],proposed:[cal("m1"),note]});
  expect(plan.directMutations.map(m=>m.id)).toEqual(["m1"]);expect(plan.pendingMutations.map(m=>m.id)).toEqual(["n"]);
 });
 it("proposes everything without authority",()=>{
  const plan=planChatMutations({message:"Should I add this?",authority:{calendarCommand:false},calendarItems:[],contacts:[],proposed:[cal("m1")]});
  expect(plan.directMutations).toEqual([]);expect(plan.pendingMutations).toHaveLength(1);
 });
 it("keeps Updates provenance on chat tasks",()=>{
  const task={id:"t",kind:"create_task",task:{title:"Do"}} as never;
  const plan=planChatMutations({message:"hmm",authority:{calendarCommand:false},calendarItems:[],contacts:[],proposed:[task],updateMessageId:"upd"});
  expect(plan.pendingMutations[0]).toMatchObject({task:{sourceType:"update",sourceId:"upd"}});
 });
});
describe("intent and receipts",()=>{
 it("detects current-user action requests but not quoted, negated or hypothetical text",()=>{
  expect(managerActionIntent("Please send the email to Ann")).toBe("send");
  expect(managerActionIntent("Draft a reply email")).toBe("draft");
  expect(managerActionIntent("Add a note about Ann")).toBe("workspace");
  expect(managerActionIntent("Don't send it")).toBeUndefined();
  expect(managerActionIntent("Should I add a project?")).toBeUndefined();
 });
 it("scopes mutations to the named object family",()=>{
  expect(workspaceMutationScopeMatches("update the project","update_plan")).toBe(true);
  expect(workspaceMutationScopeMatches("update the project","update_note")).toBe(false);
  expect(workspaceMutationScopeMatches("do it","update_note")).toBe(true);
 });
 it("reports calendar sync only as verified",()=>{
  const args={locale:"en",message:"Add Meet",directMutations:[cal("m1","Meet")],savedItems:[{...receiptItem,allDay:false,location:"X"}]};
  expect(calendarSaveReply({...args,calendarSync:[{status:"synced"}]})).toContain("Synced to Google Calendar.");
  expect(calendarSaveReply({...args,calendarSync:[{status:"failed"}]})).toContain("sync did not complete");
  expect(calendarSaveReply({...args,calendarSync:[{status:"disabled"}]})).toContain("Albarque only");
 });
 it("keeps a model clarifying question after a no-action notice",()=>{
  expect(noActionReply("en","Which Ann?")).toMatch(/No changes were saved or sent\. I could not complete this action\. Which Ann\?$/);
  expect(noActionReply("en","I saved it?")).not.toContain("I saved it?");
 });
});

it("keeps an explicit save request pending when the conversation requires proposal review",()=>{
 const plan=planChatMutations({message:"Add this event to my calendar",authority:{calendarCommand:true},calendarItems:[],contacts:[],proposed:[cal("review-event")],requireReview:true});
 expect(plan.directMutations).toEqual([]);
 expect(plan.pendingMutations).toHaveLength(1);
});

describe("notes (Phase 4f-iv)",()=>{
 const newNote=(id:string,extra:object={})=>({id,kind:"create_note",title:"Ideas",folderPath:"Projects",noteType:"research",bodyMd:"x",...extra}) as never;
 const edit=(id:string)=>({id,kind:"update_note",noteId:"saved-note",patch:{bodyMd:"y"}}) as never;
 const base={authority:{calendarCommand:false},calendarItems:[],contacts:[]};
 it("saves a new note directly even when the user didn't ask for one by name",()=>{
  const plan=planChatMutations({...base,message:"What do you think about these ideas?",proposed:[newNote("n1")]});
  expect(plan.directMutations.map(m=>m.id)).toEqual(["n1"]);expect(plan.pendingMutations).toEqual([]);
 });
 it("sends an edit to an existing note for approval, even on an explicit command",()=>{
  const plan=planChatMutations({...base,message:"Update my note to add the deadline",proposed:[edit("e1"),newNote("n1")]});
  expect(plan.directMutations.map(m=>m.id)).toEqual(["n1"]);expect(plan.pendingMutations.map(m=>m.id)).toEqual(["e1"]);
 });
 it("keeps a new note pending when it depends on a change that waits for approval",()=>{
  const folder={id:"f1",kind:"create_folder",path:"Grants",role:"x",routingGuidance:"y"} as never;
  const plan=planChatMutations({...base,message:"What do you think?",proposed:[folder,newNote("n1",{dependsOnMutationIds:["f1"]})]});
  expect(plan.directMutations).toEqual([]);expect(plan.pendingMutations.map(m=>m.id)).toEqual(["f1","n1"]);
 });
 it("keeps everything pending in a review-only turn",()=>{
  const plan=planChatMutations({...base,message:"Create a note",proposed:[newNote("n1")],requireReview:true});
  expect(plan.directMutations).toEqual([]);expect(plan.pendingMutations.map(m=>m.id)).toEqual(["n1"]);
 });
 it("links each saved note, escaping brackets in the title",()=>{
  expect(notesSavedReply("en",[{id:"a b",title:"Plan [draft]\nv2"}])).toBe("Saved note: [Plan \\[draft\\] v2](/knowledge?view=notes&note=a%20b)");
  expect(notesSavedReply("ja",[{id:"n",title:"計画"}])).toBe("メモを保存しました：[計画](/knowledge?view=notes&note=n)");
  expect(notesSavedReply("zh-CN",[{id:"n",title:"计划"}])).toBe("已保存笔记：[计划](/knowledge?view=notes&note=n)");
 });
 it("says a note edit is not done yet and links the suggestion",()=>{
  expect(noteEditsPendingReply("en","p 1",["Weekly plan"])).toBe("The edit to “Weekly plan” has not been made yet. [Review and approve it](/proposals?proposal=p%201).");
  expect(noteEditsPendingReply("ja","p",["計画"])).toContain("[確認して承認する](/proposals?proposal=p)");
 });
});
