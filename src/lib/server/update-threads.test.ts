import { beforeEach, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({db:null as any,group:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>m.db}));
vi.mock("@/lib/update-threads",async original=>{
 const actual=await original<typeof import("@/lib/update-threads")>();
 m.group.mockImplementation(actual.groupUpdateThreads);
 return{...actual,groupUpdateThreads:m.group};
});
import {loadUpdateThreads,markUpdateThreadRead,readUpdateThreadHistory} from "./update-threads";
import {getManagerUpdateThread} from "./manager-conversations";
import {scheduleRemovalClaimId} from "./schedule-removals";
const event={title:"ICC",startsAt:"2026-11-10T06:15:00Z",location:"Lounge",timeZone:"Asia/Tokyo"};
const publication=(id:string,at:string,source="receipt")=>({id,role:"assistant",body:"Message "+id,created_at:at,metadata:{calendarGap:{sourceId:source,sourceVersion:"v1",event}}});
function database(rows:any[],foreign:any[]=[],mailRows?:any[],findings:any[]=[],claims:any[]=[]) {
 const calls:any[]=[];const receipts=new Set<string>(); const settings={read_at:"1970-01-01",time_zone:"Asia/Tokyo"};
 const db={rpc:vi.fn(async(_name,args)=>{if(_name==="om_update_thread_sources") {const data=(mailRows??[]).filter(row=>args.p_ids.includes(row.id)).map(row=>{const revision=JSON.stringify(row);const known=args.p_known?.[row.id]; if(known!==revision)calls.push(["source-payload",row.id]); return{id:row.id,revision,source:known===revision?null:row};});return{data,error:null};} for(const id of args.p_ids)receipts.add(id);return{error:null};}),from:(table:string)=>{
  let owner="",conversation="",cursor="",cursorId="",ids:string[]|undefined,inKey="",limit=Infinity,rangeFrom=0,rangeTo=Infinity;
  const q:any={select:()=>q,order:()=>q,eq:(key:string,value:string)=>{calls.push([table,key,value]);if(key==="user_id")owner=value;if(key==="conversation_id")conversation=value;return q;},
   or:(value:string)=>{if(value.startsWith("created_at.gt.")){cursor=value.slice(14).split(",")[0];cursorId=value.match(/id\.gt\.([^)]*)/)?.[1]??"";}return q;},
   limit:(n:number)=>{limit=n;return q;},range:(a:number,b:number)=>{rangeFrom=a;rangeTo=b;return q;},in:(key:string,value:string[])=>{inKey=key;ids=value;return q;}};
  const result=()=>{
   if(table==="manager_proactive_settings")return{data:settings,error:null};
   if(table==="manager_update_findings")return{data:owner==="owner"?findings.filter(finding=>ids?.includes(finding.id)):[],error:null};
   if(table==="manager_update_calendar_cache")return{data:owner==="owner"?claims.filter(claim=>ids?.includes(claim.id)):[],error:null};
   if(table==="email_messages")calls.push(["full-mail-read"]);
   if(table==="email_messages")return{data:mailRows??[{id:"receipt",provider:"gmail",account_id:"account",sender:"ICC <icc@example.com>",gmail_thread_id:"thread",references_header:[],triage_decision_evidence:null}],error:null};
   if(table==="manager_chat_runs")return{data:[{id:"run",payload:{chatAttachments:[{name:"notes.pdf"}]}}],error:null};
   let data=owner==="owner"&&conversation==="feed"?rows:foreign;
   data=data.filter(row=>inKey==="metadata->replyTo->>messageId"?ids?.includes(row.metadata.replyTo?.messageId):row.role==="assistant"&&(row.metadata.calendarGap||row.metadata.updateFinding||row.metadata.proactive));
   if(cursor)data=data.filter(row=>row.created_at>cursor||row.created_at===cursor&&row.id>cursorId);
   return{data:data.slice(rangeFrom,Math.min(rangeTo+1,limit)),error:null};
  };
  q.maybeSingle=async()=>result();q.then=(resolve:any)=>Promise.resolve(result()).then(resolve);return q;
 }};
 return{db:db as any,calls,receipts,settings};
}
beforeEach(()=>{m.db=null;m.group.mockClear();});
it("hydrates published calendar findings from owner state and keeps them separate from mail updates",async()=>{
 const source={type:"email",id:"notice",version:"v1"};
 const first={...publication("review","2026-11-08T09:00:00Z"),metadata:{updateFinding:{id:"finding",sources:[source]}}};
 const later={...publication("mail","2026-11-09T09:00:00Z"),metadata:{updateFinding:{id:"mail-finding",sources:[source]}}};
 const occurrences=[{id:"google:thu",title:"Prescott seminar",startsAt:"2026-11-19T10:40:00+09:00"}];
 const proposals=[{occurrence:occurrences[0],reason:"Tuesday replaces Thursday",evidence:[{sourceId:"notice",title:"Schedule",quote:"The joint seminar meets Tuesday."}]}];
 const findings=[{id:"finding",review:true,key:"prescott",occurrences,proposals,dismissed_at:null as string|null}];
 const {db,calls}=database([first,later],[],[],findings);
 const page=await readUpdateThreadHistory("owner","feed",undefined,db);
 expect(page.messages.map(message=>message.id)).toEqual(["mail","review"]);
 expect(page.messages[1].updateFinding).toMatchObject({dismissed:false,calendarReview:{key:"prescott",occurrences,hasDeletionProposals:true,deletionProposals:proposals}});
 expect(calls).toContainEqual(["manager_update_findings","user_id","owner"]);
 findings[0].dismissed_at="2026-11-17T00:00:00Z";
 const dismissed=(await readUpdateThreadHistory("owner","feed",undefined,db)).messages[1].updateFinding;
 expect(dismissed?.dismissed).toBe(true);
 expect(dismissed?.calendarReview?.deletionProposals).toBeUndefined();
});
it("groups through a 250-row storage boundary and keeps the latest natural message and original root",async()=>{
 const rows=Array.from({length:251},(_,i)=>publication("m"+String(i).padStart(3,"0"),new Date(Date.UTC(2026,10,9,0,i)).toISOString()));
 const {db,calls}=database(rows);const threads=await loadUpdateThreads("owner","feed",db);
 expect(threads).toHaveLength(1);expect(threads[0].messages).toHaveLength(251);
 expect(threads[0].card.id).toBe("m250");expect(threads[0].card.updateThread?.rootId).toBe("m000");
 expect(calls).toContainEqual(["manager_conversation_messages","user_id","owner"]);
 expect(db.rpc).toHaveBeenCalledWith("om_update_thread_sources",expect.objectContaining({p_user:"owner",p_ids:["receipt"]}));
});
it("marks only the selected event through the opened version, leaving later changes and other events unread",async()=>{
 const rows=[publication("first","2026-11-09T09:00:00Z"),publication("changed","2026-11-09T10:00:00Z"),publication("later","2026-11-09T11:00:00Z"),publication("other","2026-11-09T12:00:00Z","other")];
 const {db,receipts}=database(rows);await markUpdateThreadRead("owner","feed","changed",db);
 expect([...receipts]).toEqual(["first","changed"]);
 expect(db.rpc).toHaveBeenCalledWith("om_read_update_messages",{p_user:"owner",p_conversation:"feed",p_ids:["first","changed"]});
 await expect(markUpdateThreadRead("owner","feed","foreign",db)).rejects.toThrow("not found");
});
it("loads replies to every event version and duplicate alias, with attachments, in chronological order",async()=>{
 const first=publication("first","2026-11-09T09:00:00Z"),latest=publication("latest","2026-11-09T11:00:00Z");
 const reply={id:"reply",role:"user",body:"I plan to attend.",created_at:"2026-11-09T10:00:00Z",metadata:{replyTo:{messageId:"first"},chatRunId:"run"}};
 const after={id:"after",role:"assistant",body:"See you there.",created_at:"2026-11-09T12:00:00Z",metadata:{replyTo:{messageId:"latest"}}};
 const {db}=database([first,reply,latest,after]);m.db=db;
 const thread=await getManagerUpdateThread("owner","feed","latest");
 expect(thread.map(message=>message.id)).toEqual(["first","reply","latest","after"]);
 expect(thread[1].chatAttachmentNames).toEqual(["notes.pdf"]);
 expect(await getManagerUpdateThread("foreign-owner","feed","latest")).toEqual([]);
});
it("paginates event cards by latest meaningful publication, not by duplicated raw messages",async()=>{
 const rows=Array.from({length:51},(_,i)=>publication("m"+i,new Date(Date.UTC(2026,10,9,0,i)).toISOString(),"receipt-"+i));
 const {db}=database(rows);const page=await readUpdateThreadHistory("owner","feed",undefined,db);
 expect(page.messages).toHaveLength(50);expect(page.messages[0].id).toBe("m50");expect(page.nextCursor).toBeTruthy();
 const last=page.messages.at(-1)!;const older=await readUpdateThreadHistory("owner","feed",{at:last.createdAt!,id:last.id},db);
 expect(older.messages.map(message=>message.id)).toEqual(["m0"]);expect(older.nextCursor).toBeNull();
});

it("allows an older duplicate deep link to acknowledge its visible event version",async()=>{
 const first=publication("first","2026-11-09T09:00:00Z"),copy={...publication("copy","2026-11-09T10:00:00Z"),body:"Message first"};
 const {db,receipts}=database([first,copy]);await markUpdateThreadRead("owner","feed","copy",db);
 expect([...receipts]).toEqual(["first","copy"]);
});

it("recovers historical cross-mailbox copies from canonical RFC identity and preserves alias replies",async()=>{
 const first={id:"first",role:"assistant",body:"ICC meets tomorrow at the lounge.",created_at:"2026-11-09T09:00:00Z",metadata:{proactive:{sourceMessageId:"receipt",highlight:{summary:"ICC meets tomorrow at the lounge."}}}};
 const copy={...first,id:"copy",body:"The ICC reminder confirms tomorrow's session.",created_at:"2026-11-09T10:00:00Z",metadata:{proactive:{sourceMessageId:"mail-copy",highlight:{summary:"The ICC reminder confirms tomorrow's session."}}}};
 const reply={id:"reply",role:"user",body:"I will bring my student ID.",created_at:"2026-11-09T11:00:00Z",metadata:{replyTo:{messageId:"copy"}}};
 const receipt={id:"receipt",account_id:"a",provider:"gmail",sender:"ICC <icc@example.com>",subject:"ICC reminder",message_id:"<original@example.com>",text_body:"ICC meets November 10 at the ICC Lounge.",html_body:null,references_header:[],gmail_thread_id:"thread-a",triage_decision_evidence:{legacy:true}};
 const second={...receipt,id:"mail-copy",account_id:"b",sender:'"ICC" <icc@example.com>',message_id:"original@example.com",gmail_thread_id:"thread-b"};
 const {db}=database([first,copy,reply],[],[receipt,second]);m.db=db;
 const threads=await loadUpdateThreads("owner","feed",db);
 expect(threads).toHaveLength(1);expect(threads[0].messages.map(message=>message.id)).toEqual(["first"]);
 expect(threads[0].card.updateThread?.sourceIds).toEqual(["receipt","mail-copy"]);
 expect((await getManagerUpdateThread("owner","feed","copy")).map(message=>message.id)).toEqual(["first","reply"]);
 const changed=database([first,copy],[],[receipt,{...second,text_body:"The venue has changed to Room 302."}]);
 expect(await loadUpdateThreads("owner","feed",changed.db)).toHaveLength(2);
});

it("reuses unchanged source payloads but immediately observes body, publication and read-state changes", async()=>{
 const mail={id:"receipt",account_id:"a",provider:"gmail",sender:"ICC <icc@example.com>",subject:"ICC",message_id:"<same@example.com>",text_body:"Original",html_body:null,references_header:[],triage_decision_evidence:null};
 const rows=[publication("first","2026-11-09T09:00:00Z")];
 const {db,calls}=database(rows,[],[mail]);
 const first=await loadUpdateThreads("owner","feed",db);
 expect(await loadUpdateThreads("owner","feed",db)).toEqual(first);
 expect(calls.filter(call=>call[0]==="full-mail-read"||call[0]==="source-payload")).toHaveLength(1);
 mail.text_body="Changed";
 rows.push(publication("new","2026-11-09T10:00:00Z"));
 const fresh=await loadUpdateThreads("owner","feed",db);
 expect(fresh[0].card.id).toBe("new");
 expect(fresh[0].card.updateThread?.unreadCount).toBe(2);
 expect(calls.filter(call=>call[0]==="full-mail-read"||call[0]==="source-payload")).toHaveLength(2);
 rows[0].metadata={...rows[0].metadata,updateReadAt:"2026-11-09T10:01:00Z"} as any;
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.unreadCount).toBe(1);
});
it("observes global read markers, deletion, timezone and owner isolation on warm history",async()=>{
 const source={id:"read-source",provider:"gmail",account_id:"a",sender:"a@example.com",subject:"Event",text_body:"body",message_id:"<event@example.com>",triage_decision_evidence:null};
 const mail=[source];const rows=[publication("read-publication","2026-11-09T09:00:00Z",source.id)];
 const {db,settings}=database(rows,[],mail);
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.read).toBe(false);
 settings.read_at="2026-11-09T10:00:00Z";
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.read).toBe(true);
 settings.time_zone="UTC";
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.read).toBe(true);
 expect(await loadUpdateThreads("other-owner","feed",db)).toEqual([]);
 mail.splice(0); // A cached deleted source must no longer participate in grouping.
 expect((await loadUpdateThreads("owner","feed",db))[0].card.id).toBe("read-publication");
 rows.splice(0);expect(await loadUpdateThreads("owner","feed",db)).toEqual([]);
});
it("never serves stale cached identity on a failed database validation and isolates caller mutation",async()=>{
 const {db}=database([publication("cache-isolation","2026-11-09T09:00:00Z")]);
 const first=await loadUpdateThreads("owner","feed",db);first[0].memberIds.push("caller-change");
 expect((await loadUpdateThreads("owner","feed",db))[0].memberIds).not.toContain("caller-change");
 db.rpc.mockResolvedValueOnce({data:null,error:{message:"unavailable"}});
 await expect(loadUpdateThreads("owner","feed",db)).rejects.toThrow("source identity");
});
it("reuses the complete grouping projection across pages while regrouping new publications and read markers",async()=>{
 const rows=Array.from({length:251},(_,i)=>publication("perf-"+String(i).padStart(3,"0"),new Date(Date.UTC(2026,10,8,0,i)).toISOString()));
 const {db,settings}=database(rows);
 const cold=await loadUpdateThreads("owner","feed",db);
 const warm=await loadUpdateThreads("owner","feed",db);
 expect(warm).toEqual(cold);expect(m.group).toHaveBeenCalledOnce();
 await readUpdateThreadHistory("owner","feed",{at:"2026-11-09T00:00:00Z",id:"older"},db);
 expect(m.group).toHaveBeenCalledOnce();
 rows.push(publication("perf-new","2026-11-09T10:00:00Z"));
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.unreadCount).toBe(252);
 expect(m.group).toHaveBeenCalledTimes(2);
 settings.read_at="2026-11-09T11:00:00Z";
 expect((await loadUpdateThreads("owner","feed",db))[0].card.updateThread?.read).toBe(true);
 expect(m.group).toHaveBeenCalledTimes(3);
});
it("keeps all versions through equal-timestamp keyset boundaries",async()=>{
 const rows=Array.from({length:251},(_,i)=>publication("equal-"+String(i).padStart(3,"0"),"2026-11-09T08:00:00Z"));
 const {db}=database(rows);const result=await loadUpdateThreads("owner","feed",db);
 expect(result[0].memberIds).toHaveLength(251);
 expect(result[0].card.id).toBe("equal-250");
 expect(await loadUpdateThreads("owner","feed",db)).toEqual(result);
});

it("shows removed dates as removed and resolves a review once every proposed date is removed",async()=>{
 const source={type:"email",id:"notice",version:"v1"};
 const review={...publication("review","2026-11-08T09:00:00Z"),metadata:{updateFinding:{id:"finding",sources:[source]}}};
 const occurrences=[{id:"google:jan7",title:"Prescott seminar",startsAt:"2027-01-07T10:40:00+09:00"},{id:"google:jan14",title:"Prescott seminar",startsAt:"2027-01-14T10:40:00+09:00"}];
 const proposals=occurrences.map(occurrence=>({occurrence,reason:"Winter break",evidence:[{sourceId:"notice",title:"Schedule",quote:"We will not meet on Jan 7."}]}));
 const findings=[{id:"finding",review:true,key:"prescott",occurrences,proposals,dismissed_at:null}];
 const claims=[{id:scheduleRemovalClaimId("google:jan7"),payload:{status:"deleted"}}];
 const {db}=database([review],[],[],findings,claims);
 const partial=(await readUpdateThreadHistory("owner","feed",undefined,db)).messages[0].updateFinding;
 expect(partial?.dismissed).toBe(false);
 expect(partial?.calendarReview?.deletionProposals?.map(item=>item.removal)).toEqual(["deleted",undefined]);
 claims.push({id:scheduleRemovalClaimId("google:jan14"),payload:{status:"running"}});
 const uncertain=(await readUpdateThreadHistory("owner","feed",undefined,db)).messages[0].updateFinding;
 expect(uncertain?.dismissed).toBe(false);
 expect(uncertain?.calendarReview?.deletionProposals?.map(item=>item.removal)).toEqual(["deleted","unverified"]);
 claims[1].payload.status="deleted";
 const done=(await readUpdateThreadHistory("owner","feed",undefined,db)).messages[0].updateFinding;
 expect(done?.dismissed).toBe(true);
 expect(done?.calendarReview).toMatchObject({key:"prescott",hasDeletionProposals:true});
 expect(done?.calendarReview?.deletionProposals).toBeUndefined();
});
