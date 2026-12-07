import { expect, it } from "vitest";
import type { ChatMessage } from "./types";
import { groupUpdateThreads, type UpdateThreadSource } from "./update-threads";
const event = {title:"ICC Japanese Chat Club",startsAt:"2026-11-10T06:15:00Z",location:"ICC Lounge, Building 3, Ground Floor",timeZone:"Asia/Tokyo"};
const message = (id:string,summary:string,minute=0,changeKey=id):ChatMessage => ({id,role:"assistant",body:summary,createdAt:`2026-11-09T09:${String(minute).padStart(2,"0")}:00Z`,
 proactive:{eventId:id,sourceMessageId:"receipt",sender:"ICC",receivedAt:"2026-11-09",highlight:{kind:"development",summary,significance:"",nextStep:"",replyAppropriate:false,evidence:[],importance:{category:"commitment",consequence:"Your session details changed",evidence:summary,situationKey:"email-path",changeKey}}}});
const source:UpdateThreadSource={id:"receipt",account:"gmail:owner",thread:"icc",sender:"icc@hollin.jp",event};
it("groups the two ICC publication paths and suppresses a repeated complete receipt without a new badge",()=>{
 const first=message("first","The ICC Japanese Chat Club meets on Nov 10, 3:15–4:15 p.m., at ICC Lounge, Building 3, Ground Floor.");
 const gap:ChatMessage={id:"gap",role:"assistant",body:"The reminder says the ICC session is on 2026-11-10.",createdAt:"2026-11-09T10:00:00Z",calendarGap:{sourceId:"receipt",sourceVersion:"different-hash-format",event}};
 const groups=groupUpdateThreads([gap,first],[source]);
 expect(groups).toHaveLength(1);expect(groups[0].messages.map(m=>m.id)).toEqual(["first"]);
 expect(groups[0].memberIds).toEqual(["first","gap"]);
 expect(groups[0].card.updateThread).toMatchObject({rootId:"first",updateCount:0,unreadCount:1});
 expect(groups[0].card.createdAt).toBe(first.createdAt);
});
it("preserves recovered ticket facts that were missing from older prose",()=>{
 const first=message("incomplete","The event date and venue are missing.");
 const gap:ChatMessage={id:"recovered",role:"assistant",body:"Your ticket has a confirmed date and venue.",createdAt:"2026-11-09T10:00:00Z",calendarGap:{sourceId:"receipt",sourceVersion:"v1",event}};
 expect(groupUpdateThreads([gap,first],[source])[0].messages.map(m=>m.id)).toEqual(["incomplete","recovered"]);
});
it("appends meaningful venue changes, retains the original and clears only that thread's read messages",()=>{
 const original=message("original","ICC meets tomorrow.");
 const changed=message("changed","The ICC session has moved to Room 302.",20);
 const repeat=message("repeat","The session venue is Room 302.",30,"changed");
 const other={...message("other","Hollin confirmed unauthorized access.",25),proactive:{...message("other","security").proactive!,sourceMessageId:"security"}};
 const groups=groupUpdateThreads([repeat,other,changed,original],[source]);
 expect(groups).toHaveLength(2);const thread=groups.find(g=>g.memberIds.includes("original"))!;
 expect(thread.messages.map(m=>m.id)).toEqual(["original","changed"]);
 expect(thread.card.id).toBe("changed");expect(thread.card.updateThread).toMatchObject({rootId:"original",updateCount:1,unreadCount:2});
 const read=groupUpdateThreads([{...original,updateReadAt:"read"},{...changed,updateReadAt:"read"},repeat,other],[source]);
 expect(read.find(g=>g.memberIds.includes("changed"))?.card.updateThread?.read).toBe(true);
 expect(read.find(g=>g.memberIds.includes("other"))?.card.updateThread?.read).toBe(false);
});
it("does not merge recurring occurrences, unrelated objects, or similarly titled events across accounts",()=>{
 const a=message("a","November session");const b={...message("b","December session"),proactive:{...a.proactive!,sourceMessageId:"december"}};
 const december={...source,id:"december",event:{...event,startsAt:"2026-12-10T06:15:00Z"}};
 const other={...message("other","November session"),proactive:{...a.proactive!,sourceMessageId:"other" ,highlight:{...a.proactive!.highlight!,importance:undefined}}};
 expect(groupUpdateThreads([a,b,other],[source,december,{...source,id:"other",account:"another-account",thread:"different"}])).toHaveLength(3);
});
it("joins the same occurrence across receipt emails but preserves unrelated titles at the same time",()=>{
 const a=message("a","Original session");const b={...message("b","Venue corrected"),proactive:{...a.proactive!,sourceMessageId:"correction",highlight:{...a.proactive!.highlight!,importance:undefined}}};
 expect(groupUpdateThreads([a,b],[source,{...source,id:"correction",thread:"separate-mail",event:{...event,location:"Room 302"}}])).toHaveLength(1);
 expect(groupUpdateThreads([a,b],[source,{...source,id:"correction",event:{...event,title:"Different club"}}])).toHaveLength(2);
});
it("joins immutable database revisions by their root even after a time change",()=>{
 const a=message("root","Starts at 3:15");const b={...message("new","Starts at 4:15",10),updateSnapshotRootId:"root"};
 expect(groupUpdateThreads([b,a])[0].messages.map(m=>m.id)).toEqual(["root","new"]);
});

it("keeps similarly titled appointments from different organizers separate",()=>{
 const a=message("a","Appointment"),b={...message("b","Appointment"),proactive:{...a.proactive!,sourceMessageId:"other"}};
 expect(groupUpdateThreads([a,b],[source,{...source,id:"other",thread:"other",sender:"other@example.com"}])).toHaveLength(2);
});

it("retains a meaningful return to an earlier state from a new correction",()=>{
 const original=message("first","The venue is ICC Lounge.",0,"lounge");
 const changed=message("second","The venue is Room 302.",10,"room302");
 const restored={...message("restored","The venue is ICC Lounge again.",20,"lounge"),proactive:{...message("restored","The venue is ICC Lounge again.",20,"lounge").proactive!,sourceMessageId:"new-correction"}};
 const result=groupUpdateThreads([original,changed,restored],[source,{...source,id:"new-correction"}]);
 expect(result[0].messages.map(message=>message.id)).toEqual(["first","second","restored"]);
});

it("keeps an explicitly rescheduled time in the same occurrence conversation",()=>{
 const a=message("first","ICC starts at 3:15.");
 const b={...message("changed","ICC starts at 4:15.",10),proactive:{...a.proactive!,sourceMessageId:"correction",highlight:{...a.proactive!.highlight!,summary:"ICC starts at 4:15.",importance:undefined,evidence:[{messageId:"correction",quote:"The session has moved from 3:15 p.m. to 4:15 p.m."}]}}};
 const correction={...source,id:"correction",event:{...event,startsAt:"2026-11-10T07:15:00Z"}};
 expect(groupUpdateThreads([a,b],[source,correction])).toHaveLength(1);
 const uncertain={...b,proactive:{...b.proactive,highlight:{...b.proactive.highlight,evidence:[{messageId:"correction",quote:"The session might be moved from 3:15 p.m. to 4:15 p.m."}]}}};
 expect(groupUpdateThreads([a,uncertain],[source,correction])).toHaveLength(2);
});

it("folds historical copies of the same verified delivery across mailbox accounts without a false update",()=>{
 const first=message("first","The ICC Japanese Chat Club reminder says the session is on Nov 10.");
 first.proactive!.highlight!.importance=undefined;
 const second={...message("second","The ICC Japanese Chat Club meets on Nov 10.",5),proactive:{...first.proactive!,sourceMessageId:"copy",highlight:{...first.proactive!.highlight!,summary:"The ICC Japanese Chat Club meets on Nov 10."}}};
 const deliveries=[{...source,event:undefined,deliveryKey:"verified-original"},{...source,id:"copy",account:"second-mailbox",thread:"different-provider-thread",event:undefined,deliveryKey:"verified-original"}];
 const groups=groupUpdateThreads([first,second],deliveries);
 expect(groups).toHaveLength(1);
 expect(groups[0].messages.map(message=>message.id)).toEqual(["first"]);
 expect(groups[0].memberIds).toEqual(["first","second"]);
 expect(groups[0].card.updateThread?.updateCount).toBe(0);
});

it("keeps a regenerated calendarReview even when it cites a cross-account copy of the same email",()=>{
 const review = (id:string, sourceId:string, summary:string, changeKey:string, minute:number): ChatMessage => ({
  id, role:"assistant", body:summary, createdAt:`2026-11-21T09:${String(minute).padStart(2,"0")}:00Z`,
  updateFinding:{
   id:"finding-1", summary, significance:"Calendar vs email", nextStep:"Confirm Dec 10.", urgent:false,
   sources:[{type:"email", id:sourceId, title:"Schedule for Joint Seminar", version:"v1", body:"Quote", quotes:["Quote"], links:[]}],
   calendarReview:{key:"prescott"},
   importance:{category:"commitment", consequence:"Calendar vs email", evidence:summary, situationKey:"calendar-review:prescott", changeKey},
  },
 });
 const stale = review("stale", "receipt", "Review Jan 7 and Dec 10.", "change-v1", 0);
 const regenerated = review("regenerated", "copy", "Review Dec 10; Jan 7 was removed.", "change-v2", 10);
 const duplicate = review("duplicate", "copy", "Review Dec 10; Jan 7 was removed.", "change-v2", 20);
 const deliveries = [
  {...source, event:undefined, deliveryKey:"verified-original"},
  {...source, id:"copy", account:"second-mailbox", thread:"different-provider-thread", event:undefined, deliveryKey:"verified-original"},
 ];
 const groups = groupUpdateThreads([stale, regenerated, duplicate], deliveries);
 expect(groups).toHaveLength(1);
 expect(groups[0].messages.map(m => m.id)).toEqual(["stale", "regenerated"]);
 expect(groups[0].card.id).toBe("regenerated");
});
