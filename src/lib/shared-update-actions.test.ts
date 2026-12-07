import type {SharedUpdateAction} from "./shared-update-actions";
import {expect,it} from "vitest";
import {savedUpdateActionHref, updateActionSources, actionsForUpdate, sharedActionLabel, updateNewsPreview} from "./shared-update-actions";
import type {ChatMessage} from "./types";
const message={id:"update",role:"assistant",body:"Reminder",calendarGap:{sourceId:"email",event:{title:"Chat club",startsAt:"2026-11-10T06:15:00Z"}}} as ChatMessage;
it("binds two surfaces to exact source and action identity without matching subjects",()=>{
 const actions=[{id:"proposal:p:m",proposalId:"p",mutationId:"m",title:"Chat club",kind:"calendar",state:"review" as const,sourceIds:["email"]},{id:"other",proposalId:"other",title:"Chat club",kind:"calendar",state:"saved" as const,sourceIds:["another-email"]}];
 expect(updateActionSources(message)).toEqual(["email"]);
 expect(actionsForUpdate(message,actions)).toEqual([actions[0]]);
});
it("keeps handled and dismissed outcomes separate from unread/news dismissal",()=>{
 expect(sharedActionLabel({kind:"calendar",state:"saved"},"en")).toBe("Added to calendar");
 expect(sharedActionLabel({kind:"calendar",state:"dismissed"},"en")).toBe("Proposal dismissed");
});
it("does not carry a completed calendar action into a different occurrence",()=>{
 expect(actionsForUpdate(message,[{id:"old",proposalId:"p",title:"Chat club",kind:"calendar",state:"saved",sourceIds:["email"],startsAt:"2026-11-03T06:15:00Z"}])).toEqual([]);
});

it.each(["Would you like me to add it to your calendar?","Shall I add it to your calendar?","Should I save it to your calendar?"])("keeps news facts without the redundant calendar invitation: %s",question=>{
 const facts="The concert starts at 17:30 at the hall.";
 expect(updateNewsPreview(facts+" "+question,true)).toBe(facts);
 expect(updateNewsPreview(facts+" "+question,false)).toBe(facts+" "+question);
});

it("keeps actions from every verified mailbox copy in an event conversation",()=>{
 const message={id:"one",role:"assistant",body:"ICC reminder",proactive:{sourceMessageId:"mail-a"},updateThread:{rootId:"one",messageIds:["one","two"],sourceIds:["mail-a","mail-b"],unreadCount:0,updateCount:0,read:true}} as unknown as ChatMessage;
 const actions=[{id:"saved",proposalId:"p1",title:"Session",kind:"calendar",state:"saved",sourceIds:["mail-a"]},{id:"review",proposalId:"p2",title:"Session",kind:"calendar",state:"review",sourceIds:["mail-b"]}] as SharedUpdateAction[];
 expect(actionsForUpdate(message,actions).map(action=>action.id)).toEqual(["saved","review"]);
});

it.each([
  ["calendar_item", "/calendar?itemId=item%2Fid"],
  ["project", "/projects?project=item%2Fid"],
  ["relationship", "/relationships/item%2Fid"],
  ["note", "/knowledge?view=notes&note=item%2Fid"],
  ["task", undefined],
])("routes saved %s objects to their exact supported destination", (objectType, href) => {
  const action: SharedUpdateAction = { id: "link", proposalId: "p", title: "", kind: "", state: "saved", sourceIds: [], object: { objectType, objectId: "item/id" } };
  expect(savedUpdateActionHref(action)).toBe(href);
  expect(savedUpdateActionHref({ ...action, state: "review" })).toBeUndefined();
});
