import {describe,it,expect,vi} from "vitest";
import {emailEvidenceAllowsClaims,boundEmailEvidence,evidenceTerms,evidenceChatContext,evidencePacketCurrent,retrieveEmailEvidence,isEmailInvestigationRequest,type EvidenceSource} from "./email-evidence";
import {initialWorkspace} from "@/lib/sample-workspace";
const source=(id:string,body:string,date="2026-10-21T00:00:00Z"):EvidenceSource=>({id,sender:"Office <office@example.invalid>",subject:"RA working hours",text_body:body,received_at:date,source_version:`v-${id}`,direction:"incoming",gmail_thread_id:id,account_key:"account",thread_key:id});
describe("bounded history evidence",()=>{
 it("honors an explicit mailbox investigation across offers, notices, agreements and sent responses",async()=>{
  const offer=source("offer","Professor Ishida offers a research assistant role.");
  const warning=source("warning","Your contracted weekly hours are already at capacity.");
  const contract=source("contract","Professor Morita: existing RA contract is 19 hours per week.","2025-04-01T00:00:00Z");
  const sent={...source("sent","Could we reduce the contracted hours?"),direction:"outgoing"};
  const rpc=vi.fn().mockResolvedValueOnce({data:[offer,warning],error:null}).mockResolvedValueOnce({data:[contract,sent,offer],error:null});
    const all=[offer,warning,contract,sent];
  rpc.mockResolvedValueOnce({data:{sources:all,states:all.map(s=>({accountKey:"account",threadKey:s.id,incoming:s.direction==="incoming"?{id:s.id,version:s.source_version,accountRevision:null}:null,outgoing:s.direction==="outgoing"?{id:s.id,version:s.source_version,accountRevision:null}:null}))},error:null});
  const packet=await retrieveEmailEvidence("owner",{query:"Find relevant RA emails and existing contract",workspace:initialWorkspace,seedIds:["offer"],automatic:false},{rpc} as never);
  expect(rpc).toHaveBeenCalledTimes(3);expect(packet.version).toBe(2);expect(packet.sources.map(s=>s.id)).toEqual(expect.arrayContaining(["offer","warning","contract","sent"]));
  expect(packet.sources[0].id).toBe("offer");expect(evidenceChatContext(packet).messages.find(m=>m.messageId==="sent")?.direction).toBe("outgoing");
  for(const [,args] of rpc.mock.calls.slice(0,2)){expect(args.p_user_id).toBe("owner");expect(args.p_limit).toBe(100);expect(args.p_automatic).toBe(false);}
 });
 it("caps multilingual payloads at 24 sources and 48 KiB",()=>{
  const rows=Array.from({length:200},(_,i)=>source(String(i),"勤務時間契約".repeat(4000)));
  const packet=boundEmailEvidence(rows,"0");expect(packet.sources.length).toBeLessThanOrEqual(24);expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(49152);expect(packet.coverage).toMatchObject({candidateCount:200,truncated:true,bounded:true});
 });
 it("fingerprints source and account versions independently of retrieval order",()=>{
  const a=source("a","An agreement"),b=source("b","A reply");expect(boundEmailEvidence([a,b]).fingerprint).toBe(boundEmailEvidence([b,a]).fingerprint);
  expect(boundEmailEvidence([a,{...b,account_revision:2}]).fingerprint).not.toBe(boundEmailEvidence([a,b]).fingerprint);
 });
 it("refuses stale or no-longer-authorized supporting evidence",async()=>{
  const a=source("a","An agreement"),b=source("b","A reply");const packet=boundEmailEvidence([a,b]);
  expect(await evidencePacketCurrent("owner",packet,true,{rpc:vi.fn().mockResolvedValue({data:[a],error:null})} as never)).toBe(false);
 });
 it("searches RA and Japanese concepts without using domains as identity",()=>{
  expect(evidenceTerms("RA job from Hollin working hours")).toContain("勤務時間");expect(evidenceTerms("office@example.invalid")).toEqual([]);
  const jaTerms=evidenceTerms("RAの雇用申請に際し、週所定時間のご確認。他の雇用契約の変更について教えてください。");
  expect(jaTerms).toEqual(expect.arrayContaining(["RA","勤務時間","雇用申請","雇用契約","変更"]));
  expect(isEmailInvestigationRequest("Find relevant emails for my RA contract")).toBe(true);expect(isEmailInvestigationRequest("Summarize today's emails")).toBe(false);
 });
 it("does not hide search failures as empty evidence",async()=>{
  await expect(retrieveEmailEvidence("owner",{query:"RA email"},{rpc:vi.fn().mockResolvedValue({data:null,error:{message:"private DB diagnostic"}})} as never)).rejects.toThrow("EMAIL_EVIDENCE_UNAVAILABLE");
 });
});

it("keeps supporting replies and promises amid noisy history during an explicit investigation",async()=>{
 const scope=(s:EvidenceSource,thread:string)=>({...s,account_key:"account",thread_key:thread,gmail_thread_id:thread});
 const trigger=scope(source("trigger","What revised contract hours should I propose? A research collaboration is also available."),"prof-a");
 const promise=scope({...source("promise","I will reduce the other RA contract before taking this role.","2026-10-26T00:00:00Z"),direction:"outgoing"},"prof-b");
 const progress=scope(source("progress","Please let me know the progress of the adjustment.","2026-10-29T00:00:00Z"),"prof-b");
 const noise=Array.from({length:70},(_,i)=>scope(source("noise-"+i,"An unrelated daily newsletter."),"noise-thread-"+i));
 const candidates=[trigger,promise,...noise];
 const rpc=vi.fn(async(name:string,args:any)=>{
  if(name==="om_updates_search_email_evidence")return {data:candidates,error:null};
  const seeds=candidates.filter(s=>args.p_ids.includes(s.id));const selected=[...seeds,...(seeds.some(s=>s.thread_key==="prof-b")?[progress]:[])];
  const states=seeds.map(s=>({accountKey:"account",threadKey:s.thread_key!,incoming:s.thread_key==="prof-b"?{id:progress.id,version:progress.source_version,accountRevision:null}:{id:s.id,version:s.source_version,accountRevision:null},outgoing:s.thread_key==="prof-b"?{id:promise.id,version:promise.source_version,accountRevision:null}:null}));
  return {data:{states,sources:selected},error:null};
 });
 const packet=await retrieveEmailEvidence("owner",{query:"Find RA contract hours adjustment progress",seedIds:[trigger.id],automatic:false},{rpc} as never);
 expect(packet.sources[0].id).toBe("trigger");
 expect(packet.coverage.criticalSourceIds).toEqual(expect.arrayContaining(["trigger","promise","progress"]));
 expect(packet.sources.find(s=>s.id==="progress")?.text_body).toContain("progress");
 expect(packet.threadStates?.some(s=>s.outgoing?.id==="promise"&&s.incoming?.id==="progress")).toBe(true);
 expect(rpc.mock.calls.filter(([name])=>name==="om_updates_search_email_evidence")).toHaveLength(2);
 expect(rpc.mock.calls[2][1].p_ids.length).toBeLessThanOrEqual(4);expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(49152);
});
it("pins critical multilingual evidence instead of evicting it during byte trimming",()=>{
 const trigger=source("trigger","勤務時間をどう調整しますか。".repeat(400));
 const sent={...source("promise","契約変更の手続きを進めています。".repeat(400)),direction:"outgoing",thread_key:"trigger",gmail_thread_id:"trigger"};
 const state={accountKey:"account",threadKey:"trigger",incoming:{id:trigger.id,version:trigger.source_version,accountRevision:null},outgoing:{id:sent.id,version:sent.source_version,accountRevision:null}};
 const packet=boundEmailEvidence([trigger,sent,...Array.from({length:60},(_,i)=>source("noise"+i,"不関連資料".repeat(5000)))],"trigger",2,{threadStates:[state],pinnedIds:["trigger","promise"],query:"契約変更 勤務時間"});
 expect(packet.sources.map(s=>s.id)).toEqual(expect.arrayContaining(["trigger","promise"]));expect(packet.version).toBe(2);expect(packet.coverage.truncated).toBe(true);expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(49152);
});
it("changes assessment identity when latest sent state changes but not when retrieval order changes",()=>{
 const a=source("a","A direct request."),b={...source("b","I am arranging the adjustment."),thread_key:"a",direction:"outgoing"};
 const state={accountKey:"account",threadKey:"a",incoming:{id:"a",version:a.source_version,accountRevision:null},outgoing:{id:"b",version:b.source_version,accountRevision:null}};
 const options={threadStates:[state],pinnedIds:["a","b"]};
 const original=boundEmailEvidence([a,b],"a",2,options);
 expect(original.fingerprint).toBe(boundEmailEvidence([b,a],"a",2,options).fingerprint);
 expect(original.fingerprint).not.toBe(boundEmailEvidence([a,{...b,source_version:"new"}],"a",2,{...options,threadStates:[{...state,outgoing:{...state.outgoing,version:"new"}}]}).fingerprint);
});
it("uses the same owner-scoped database validator for v1 and v2 preflight and surfaces transport failure",async()=>{
 const rpc=vi.fn().mockResolvedValue({data:true,error:null});const packet=boundEmailEvidence([source("a","An agreement")]);
 expect(await evidencePacketCurrent("owner",packet,true,{rpc} as never)).toBe(true);
 expect(rpc).toHaveBeenCalledWith("om_updates_email_evidence_current",expect.objectContaining({p_user:"owner",p_packet:packet,p_automatic:true}));
 rpc.mockResolvedValue({data:null,error:{message:"private diagnostic"}});await expect(evidencePacketCurrent("owner",packet,true,{rpc} as never)).rejects.toThrow("EMAIL_EVIDENCE_UNAVAILABLE");
});
it("does not turn unavailable latest-thread retrieval into apparently complete context",async()=>{
 const row=source("a","A direct request.");const rpc=vi.fn().mockResolvedValueOnce({data:[row],error:null}).mockResolvedValueOnce({data:[row],error:null}).mockResolvedValueOnce({data:null,error:{message:"snapshot unavailable"}});
 await expect(retrieveEmailEvidence("owner",{query:"request",seedIds:["a"]},{rpc} as never)).rejects.toThrow("EMAIL_EVIDENCE_UNAVAILABLE");
});

it("limits incomplete context to the triggering conversation while retaining its sent evidence",()=>{
 const trigger=source("a","A request"),sent={...source("sent","The request has been accepted."),thread_key:"a"},other=source("other","An unrelated promise");
 const packet=boundEmailEvidence([trigger,sent,other],"a");packet.coverage.contextComplete=false;
 expect(emailEvidenceAllowsClaims(packet,["a","sent"])).toBe(true);expect(emailEvidenceAllowsClaims(packet,["a","other"])).toBe(false);expect(emailEvidenceAllowsClaims(packet,["foreign"])).toBe(false);
});

it("fits the PostgreSQL jsonb text limit, including separator whitespace",()=>{
 // PostgreSQL jsonb::text inserts a space after each comma and colon.
 const pgText=(value:unknown):string=>Array.isArray(value)?"["+value.map(pgText).join(", ")+"]":value!==null&&typeof value==="object"?"{"+Object.entries(value).filter(([,v])=>v!==undefined).map(([k,v])=>JSON.stringify(k)+": "+pgText(v)).join(", ")+"}":JSON.stringify(value);
 for(let length=1000;length<=5000;length+=37){
  const rows=Array.from({length:24},(_,i)=>({...source("message-"+i,"Please review this joint seminar paper. ".repeat(135).slice(0,length)),account_revision:0,recipients:Array.from({length:12},(_,n)=>`Seminar Member ${n} <member${n}@example.invalid>`),cc:["Owner <owner@example.invalid>"]}));
  const packet=boundEmailEvidence(rows,rows[0].id);
  expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(49152);
  expect(Buffer.byteLength(pgText(packet))).toBeLessThanOrEqual(49152);
  expect(packet.sources[0].id).toBe(rows[0].id);
 }
});
it("hydrates owned full alternatives after canonical eligibility when RPC text is only a preview", async () => {
 const lead="Your order is confirmed. Next, you will receive a request to accept your tickets from the original vendor. This preview omits the actual event and venue while continuing with more information about delivery. ";
 const preview={...source("ticket",lead.slice(0,200)),subject:"Ticket confirmation"};
 const rpc=vi.fn((name:string)=>{
  if(name==="om_updates_email_rows"){const q:any={order:()=>q,limit:async()=>({data:[{body:preview}],error:null})};return q;}
  return Promise.resolve({data:name==="om_updates_email_thread_state"?{sources:[preview],states:[{accountKey:"account",threadKey:"ticket",incoming:{id:"ticket",version:preview.source_version,accountRevision:null},outgoing:null}]}:[preview],error:null});
 });
 const filters:unknown[]=[];const q:any={select:()=>q,eq:(...a:unknown[])=>{filters.push(a);return q;},in:(...a:unknown[])=>{filters.push(a);return q;},then:(resolve:Function)=>resolve({data:[{id:"ticket",text_body:preview.text_body,html_body:`<p>${lead}</p><p>November 10, 2026 at 19:00, Tokyo Garden Theater.</p>`}],error:null})};
 const packet=await retrieveEmailEvidence("owner",{query:"ticket event",seedIds:["ticket"],automatic:true},{rpc,from:()=>q} as never);
 expect(packet.sources[0].text_body).toContain("November 10, 2026 at 19:00");
 expect(packet.sources[0].source_version).toBe(preview.source_version);
 expect(filters).toContainEqual(["user_id","owner"]);
 expect(filters).toContainEqual(["id",["ticket"]]);
});
