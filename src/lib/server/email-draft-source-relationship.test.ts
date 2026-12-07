import {expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({db:undefined as any}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>m.db}));
vi.mock("./email-triage-label-store",()=>({hydrateEmailLabelsForMessages:async()=>new Map()}));
import {mapInboxMessageRows} from "./email-inbox-projection";
import {listPendingEmailDrafts} from "./email-drafts";
import type {EmailMessageRow} from "./email-service-types";
function relationshipDb(){
 const reads:Array<{table:string;selection:string;owner?:string}>=[];
 const db:any={from:(table:string)=>{
  const read={table,selection:"",owner:undefined as string|undefined};reads.push(read);
  const q:any={select:(selection:string)=>{read.selection=selection;return q;},eq:(key:string,value:string)=>{if(key==="user_id")read.owner=value;return q;}};
  for(const method of ["in","is","not","or","order","limit","neq"])q[method]=()=>q;
  q.then=(resolve:Function)=>resolve(table==="email_drafts"&&/email_messages\(/.test(read.selection)?{data:null,error:{code:"PGRST201",message:"Could not embed because more than one relationship was found for email_drafts and email_messages"}}:{data:[],error:null});
  return q;
 }};
 return {db,reads};
}
it("hydrates an incoming source when drafts also have an outgoing-message relationship",async()=>{
 const {db,reads}=relationshipDb();m.db=db;
 const source={id:"incoming",sender:"Professor <prof@example.invalid>",subject:"Lecture preparation",text_body:"Please prepare the materials.",received_at:"2026-11-01T12:09:50Z",direction:"incoming",triage_priority:"high",triage_queue:"review",triage_disposition:"inbox",attachment_summaries:[]} as unknown as EmailMessageRow;
 const rows=await mapInboxMessageRows("owner",[source],db);
 expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({id:"incoming",subject:"Lecture preparation",replyState:"none"});
 expect(reads.filter(r=>r.table==="email_drafts").every(r=>r.owner==="owner")).toBe(true);
});
it("lists pending drafts without ambiguously embedding their outgoing copies",async()=>{
 const {db}=relationshipDb();m.db=db;
 await expect(listPendingEmailDrafts("owner")).resolves.toEqual([]);
});
