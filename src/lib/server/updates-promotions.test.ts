import {expect,it,vi} from "vitest";
import {filterPromotionalUpdateMessages,retirePromotionalUpdates} from "./updates-promotions";
function fixture(){
 const filters:any[]=[],writes:any[]=[];
 const emails=[{id:"dm",sender:"Instagram <notification@mail.instagram.com>",subject:"You have an unread message",text_body:"Open Instagram.",received_at:"2026-11-05",direction:"incoming"},{id:"sale",sender:"Steam",subject:"Wishlist games now on sale",text_body:"75% off today",received_at:"2026-11-03",direction:"incoming"},{id:"booking",sender:"Clinic",subject:"Your appointment is confirmed",text_body:"November 17. Next time save 20% off.",received_at:"2026-11-03",direction:"incoming"}];
 const db:any={from:(table:string)=>{
  let patch:any;const qs:any[]=[];const q:any={};
  for(const method of ["select","eq","in","is","order","limit"])q[method]=(...args:any[])=>{filters.push([table,method,...args]);qs.push([method,...args]);return q;};
  q.update=(value:any)=>{patch=value;return q;};
  q.then=(resolve:any)=>{
   if(patch)writes.push({table,patch,filters:qs});
   const ids=qs.find(c=>c[0]==="in"&&c[1]==="id")?.[2];
   const data=table==="email_messages"?emails.filter(row=>!ids||ids.includes(row.id)):table==="manager_update_findings"?[{id:"finding",sources:[{type:"email",id:"sale"}]}]:[{id:"event",message_id:"sale"}];
   return Promise.resolve(resolve({data,error:null}));
  };return q;
 }};
 return {db,filters,writes};
}
it("hides saved promotions and routine Instagram reminders, preserving transactions, user messages and original records",async()=>{
 const f=fixture(),messages:any[]=[{id:"dm",role:"assistant",body:"Unread DM",updateFinding:{sources:[{type:"email",id:"dm"}]}},{id:"m1",role:"assistant",body:"Deal",proactive:{sourceMessageId:"sale"}},{id:"m2",role:"assistant",body:"Appointment",updateFinding:{sources:[{type:"email",id:"booking"}]}},{id:"user",role:"user",body:"Keep my question"}];
 const filtered=await filterPromotionalUpdateMessages("owner",messages,f.db);
 expect(filtered.map(m=>m.id)).toEqual(["m2","user"]);expect(messages.length).toBe(4);expect(f.writes).toEqual([]);
 expect(f.filters).toContainEqual(["email_messages","eq","user_id","owner"]);
});
it("dismisses legacy and connected promotions without deleting mail or history",async()=>{
 const f=fixture();await retirePromotionalUpdates("owner",f.db);
 expect(f.writes.map(w=>w.table)).toEqual(["manager_update_findings","manager_proactive_events"]);
 expect(f.writes.every(w=>w.filters.some((c:any[])=>c[0]==="eq"&&c[1]==="user_id"&&c[2]==="owner"))).toBe(true);
 expect(f.writes[0].patch).toMatchObject({dismissal_reason:"resolved"});
});
