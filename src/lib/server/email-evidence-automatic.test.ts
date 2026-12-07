import { expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { WorkspaceObjectSourceRef } from "@/lib/types";
import { retrieveEmailEvidence, type EvidenceSource } from "./email-evidence";

const mail=(id:string,text:string,thread="thread",account="account",date="2026-11-09T00:00:00Z"):EvidenceSource=>({
 id,subject:"A personal email",sender:"Office <office@example.test>",text_body:text,received_at:date,direction:"incoming",
 source_version:"v-"+id,account_key:account,thread_key:thread,gmail_thread_id:thread,
});
function fixture(initial:EvidenceSource[], search:(args:Record<string,unknown>)=>EvidenceSource[]=()=>[]) {
 const rows=new Map(initial.map(row=>[row.id,row]));
 const rpc=vi.fn((name:string,args:Record<string,any>)=>{
  if(name==="om_updates_search_email_evidence"){
   const explicit=[...rows.values()].filter(row=>args.p_ids.includes(row.id)||args.p_threads.includes(row.gmail_thread_id));
   return Promise.resolve({data:[...new Map([...explicit,...search(args)].map(row=>[row.id,row])).values()],error:null});
  }
  if(name==="om_updates_email_rows"){
   const query={order:vi.fn(()=>query),limit:vi.fn(async(limit:number)=>({data:[...rows.values()]
    .filter(row=>args.p_threads.some((scope:any)=>scope.accountKey===row.account_key&&scope.threadKey===row.thread_key))
    .sort((a,b)=>b.received_at.localeCompare(a.received_at)).slice(0,limit).map(body=>({body})),error:null}))};
   return query;
  }
  if(name!=="om_updates_email_thread_state")throw new Error("Unexpected RPC "+name);
  const seeds=args.p_ids.flatMap((id:string)=>rows.has(id)?[rows.get(id)!]:[]);
  const scopes=[...new Set(seeds.map((row:EvidenceSource)=>row.account_key+"\0"+row.thread_key))];
  const selected=new Map<string,EvidenceSource>(seeds.map((row:EvidenceSource)=>[row.id,row]));
  const states=scopes.map(scope=>{
   const members=[...rows.values()].filter(row=>row.account_key+"\0"+row.thread_key===scope).sort((a,b)=>b.received_at.localeCompare(a.received_at));
   const ref=(direction:string)=>{const row=members.find(row=>row.direction===direction);if(!row)return null;selected.set(row.id,row);return {id:row.id,version:row.source_version,accountRevision:null};};
   return {accountKey:members[0].account_key,threadKey:members[0].thread_key,incoming:ref("incoming"),outgoing:ref("outgoing")};
  });
  return Promise.resolve({data:{states,sources:[...selected.values()]},error:null});
 });
 return {rows,rpc,db:{rpc} as never};
}
const automatic=(seed="trigger")=>({query:"Untrusted subject and email body",seedIds:[seed],automatic:true});
const sourceRef=(emailMessageId:string):WorkspaceObjectSourceRef=>({id:"ref-"+emailMessageId,objectType:"project",objectId:"plan",relation:"evidence",createdAt:"2026-11-09T00:00:00Z",emailMessageId});

it("uses the email and actual thread without any mailbox search for self-contained helpdesk and research replies",async()=>{
 for(const text of ["【案件番号：1208267】学生証を添付して再申請してください。","Vote Smart asks which outcomes and data your research needs."]){
  const trigger=mail("trigger",text),older=mail("older","Your original question.","thread","account","2026-11-08T00:00:00Z");
  const sent={...mail("sent","Thank you for your response."),direction:"outgoing"};
  const f=fixture([trigger,older,sent,mail("coupon","8%OFF クーポン","promotion"),mail("news","AI newsletter","news")]);
  const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
  expect(packet.sources.map(source=>source.id)).toEqual(expect.arrayContaining(["trigger","older","sent"]));
  expect(packet.sources).toHaveLength(3);expect(packet.sources[0].id).toBe("trigger");
  expect(f.rpc.mock.calls.some(([name])=>name==="om_updates_search_email_evidence")).toBe(false);
  expect(packet.coverage).toMatchObject({rounds:0,contextComplete:true});
 }
});

it("uses canonical account/thread keys, including RFC threads, without merging identical provider IDs in other accounts",async()=>{
 const trigger={...mail("trigger","A new reply.","smtp:m:<root@example.test>"),gmail_thread_id:null};
 const f=fixture([trigger,mail("same-thread","The earlier request.",trigger.thread_key!),mail("other-account","Unrelated private message.",trigger.thread_key!,"another-account")]);
 const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 expect(packet.sources.map(row=>row.id)).toEqual(expect.arrayContaining(["trigger","same-thread"]));
 expect(packet.sources.some(row=>row.id==="other-account")).toBe(false);
 expect(f.rpc).toHaveBeenCalledWith("om_updates_email_rows",expect.objectContaining({p_user:"owner",p_automatic:true,p_threads:[{accountKey:"account",threadKey:trigger.thread_key}]}));
});

it("searches once for an unresolved exact identifier and admits only one connected thread with three short excerpts",async()=>{
 const trigger=mail("trigger","Revised booking, reservation ID BK-5566. Please check the original booking for the arrival time.");
 const booking=mail("booking","Reservation ID BK-5566: confirmed arrival 18:00.","booking");
 const latest=mail("latest","A corrected arrival time is 18:30. "+"Booking detail ".repeat(500),"booking","account","2026-11-10T00:00:00Z");
 const sent={...mail("sent","I accept the revised arrival. "+"Booking detail ".repeat(500),"booking"),direction:"outgoing"};
 const other=mail("another-connected","Reservation ID BK-5566: older confirmation.","another","account","2025-01-01T00:00:00Z");
 const noise=[mail("coupon","8%OFF promotion from the same sender.","coupon"),mail("wrong-kind","Order ID BK-5566: unrelated.","order"),mail("partial","Reservation ID BK-55660: unrelated.","partial")];
 const f=fixture([trigger,booking,latest,sent,other,...noise],()=>[...noise,booking,other]);
 const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 const searches=f.rpc.mock.calls.filter(([name])=>name==="om_updates_search_email_evidence");
 expect(searches).toHaveLength(1);expect(searches[0][1]).toMatchObject({p_terms:["BK-5566"],p_ids:[],p_threads:[],p_limit:12,p_automatic:true,p_user_id:"owner"});
 const extras=packet.sources.filter(source=>source.id!=="trigger");
 expect(extras.map(source=>source.id).sort()).toEqual(["booking","latest","sent"]);
 expect(extras.every(source=>source.text_body.length<=1200)).toBe(true);
 expect(packet.threadStates).toHaveLength(2);expect(packet.coverage.rounds).toBe(1);
 expect(packet.coverage.criticalSourceIds).toEqual(expect.arrayContaining(["trigger","booking","latest","sent"]));
});

it("does not expand an identifier already explained in the actual thread, or an ambiguous cross-topic reference",async()=>{
 const trigger=mail("trigger","Please check the original booking, reservation ID BK-5566.");
 for(const rows of [[trigger,mail("original","Reservation ID BK-5566: arrival 18:00.")],[{...trigger,text_body:"Please check the other RA contract with Professor Ishida."}]]){
  const f=fixture(rows);await retrieveEmailEvidence("owner",automatic(),f.db);
  expect(f.rpc.mock.calls.some(([name])=>name==="om_updates_search_email_evidence")).toBe(false);
 }
});

it("uses explicit active workspace source links rather than sender or topic similarity",async()=>{
 const trigger=mail("trigger","Please review the separate contract before replying."),linked=mail("linked","The existing terms.","contract");
 const f=fixture([trigger,linked],()=>[linked,mail("topic","Same contract topic and sender.","noise")]);
 const workspace={...initialWorkspace,plans:[{...initialWorkspace.plans[0],id:"plan",status:"active" as const,sourceRefs:[sourceRef("trigger"),sourceRef("linked")]}]};
 const packet=await retrieveEmailEvidence("owner",{...automatic(),workspace},f.db);
 expect(packet.sources.map(row=>row.id).sort()).toEqual(["linked","trigger"]);
 expect(f.rpc).toHaveBeenCalledWith("om_updates_search_email_evidence",expect.objectContaining({p_terms:[],p_ids:["linked"],p_limit:12}));
});

it("does not use completed workspace links to manufacture a connection",async()=>{
 const f=fixture([mail("trigger","Please review the separate contract before replying.")]);
 const workspace={...initialWorkspace,plans:[{...initialWorkspace.plans[0],id:"plan",status:"complete" as const,sourceRefs:[sourceRef("trigger"),sourceRef("old")]}]};
 await retrieveEmailEvidence("owner",{...automatic(),workspace},f.db);
 expect(f.rpc.mock.calls.some(([name])=>name==="om_updates_search_email_evidence")).toBe(false);
});

it("rechecks the connection after a candidate changes before canonical retrieval",async()=>{
 const trigger=mail("trigger","Please see the original booking, reservation ID BK-5566."),candidate=mail("candidate","Reservation ID BK-5566: arrival 18:00.","booking");
 const f=fixture([trigger,candidate],()=>{f.rows.set("candidate",{...candidate,text_body:"Unrelated promotion.",source_version:"changed"});return [candidate];});
 const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 expect(packet.sources.map(source=>source.id)).toEqual(["trigger"]);expect(packet.coverage.contextComplete).toBe(false);
});

it("preserves the verified thread and reports incomplete context when optional lookup fails",async()=>{
 const f=fixture([mail("trigger","Please see the original booking, reservation ID BK-5566.")],()=>{throw new Error("private diagnostic");});
 const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 expect(packet.sources.map(source=>source.id)).toEqual(["trigger"]);expect(packet.coverage.contextComplete).toBe(false);
});

it("discards a candidate that loses eligibility before its canonical snapshot",async()=>{
 const candidate=mail("candidate","Reservation ID BK-5566: confirmed.","booking");
 const f=fixture([mail("trigger","Please see the original booking, reservation ID BK-5566."),candidate],()=>{f.rows.delete(candidate.id);return [candidate];});
 const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 expect(packet.sources.map(source=>source.id)).toEqual(["trigger"]);expect(packet.coverage.contextComplete).toBe(false);
});

it("caps actual thread context while retaining the trigger and latest incoming/outgoing state",async()=>{
 const trigger=mail("trigger","An older direct request.","thread","account","2026-01-01T00:00:00Z");
 const rows=Array.from({length:20},(_,index)=>({...mail("reply-"+index,"A reply. "+"detail ".repeat(1200),"thread","account",new Date(Date.UTC(2026,10,1,index)).toISOString()),direction:index%2?"outgoing":"incoming"}));
 const f=fixture([trigger,...rows]);const packet=await retrieveEmailEvidence("owner",automatic(),f.db);
 expect(packet.sources).toHaveLength(6);expect(packet.sources[0].id).toBe("trigger");
 expect(packet.sources.map(row=>row.id)).toEqual(expect.arrayContaining(["reply-18","reply-19"]));
 expect(packet.coverage.truncated).toBe(true);expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(49152);
});

it("never searches for missing or unauthorized automatic seeds",async()=>{
 const f=fixture([mail("other","An unrelated message.")]);
 expect((await retrieveEmailEvidence("owner",automatic(),f.db)).sources).toEqual([]);
 expect((await retrieveEmailEvidence("owner",{query:"search all my email",automatic:true},f.db)).sources).toEqual([]);
 expect(f.rpc.mock.calls.some(([name])=>name==="om_updates_search_email_evidence")).toBe(false);
});

it("checks the complete bounded calendar thread and still detects overflow", async () => {
 const history=Array.from({length:7},(_,i)=>mail("older-"+i,"A schedule reply.","thread","account",new Date(Date.UTC(2026,9,1+i)).toISOString()));
 const trigger=mail("trigger","The revised seminar schedule is attached.");
 const full=await retrieveEmailEvidence("owner",{...automatic(),calendarReview:true},fixture([trigger,...history]).db);
 expect(full.sources).toHaveLength(8);
 expect(full.coverage).toMatchObject({contextComplete:true,truncated:false});
 const overflow=await retrieveEmailEvidence("owner",{...automatic(),calendarReview:true},fixture([trigger,...history,...history.slice(0,3).map(row=>({...row,id:"extra-"+row.id}))]).db);
 expect(overflow.sources).toHaveLength(10);
 expect(overflow.coverage.truncated).toBe(true);
});
