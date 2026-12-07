import {createHash} from "node:crypto";
import {beforeEach,describe,it,expect,vi} from "vitest";
const mocks=vi.hoisted(()=>({rpc:vi.fn(),from:vi.fn(),claim:vi.fn(),release:vi.fn(),adapter:vi.fn(),post:vi.fn(),send:vi.fn(),close:vi.fn(),accounts:vi.fn(),rules:vi.fn(),createRule:vi.fn(),updateRule:vi.fn()}));
vi.mock("./email-triage-rules",()=>({listEmailTriageRules:mocks.rules,createEmailTriageRuleFromMessage:mocks.createRule,updateEmailTriageRule:mocks.updateRule}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({rpc:mocks.rpc,from:mocks.from})}));
vi.mock("./mail-accounts",async original=>({...await original<typeof import("./mail-accounts")>(),requireMailAccounts:()=>{},claimMailAccount:mocks.claim,releaseMailAccount:mocks.release,listMailAccounts:mocks.accounts}));
vi.mock("./mail-adapters",()=>({createMailAdapter:mocks.adapter}));
vi.mock("./mailing-list-http",()=>({postOneClick:mocks.post}));
import {confirmMailingListUnsubscribe,requestMailingListUnsubscribe,processMailingListScan,getMailingLists,setMailingListSenderBlocked,getMailingListActivity} from "./mailing-lists";
const source={account_id:"account",list_key:"id:news.example.com",sender:"News",list_id:"news.example.com",recent_count:1,last_received_at:"2026-10-20",metadata:{listId:"news.example.com",unsubscribe:"<mailto:leave@example.com?subject=remove&body=please>",oneClickVerified:false}};
const id=createHash("sha256").update("account:id:news.example.com").digest("hex");
function query(result:unknown){const q:Record<string,unknown>={};for(const method of ["select","eq","in","is","not","gte","ilike","or","range","order","update","insert","upsert"])q[method]=vi.fn(()=>q);q.single=vi.fn(async()=>result);q.maybeSingle=vi.fn(async()=>result);q.then=(resolve:(v:unknown)=>unknown)=>Promise.resolve(result).then(resolve);return q;}
describe("mailing-list request ownership and outcomes",()=>{
 beforeEach(()=>{
  vi.clearAllMocks();mocks.rpc.mockReturnValue({order:()=>({order:()=>({range:async()=>({data:[structuredClone(source)],error:null})})})});
  mocks.rules.mockResolvedValue([]);mocks.createRule.mockResolvedValue({id:"rule"});mocks.updateRule.mockResolvedValue({id:"rule"});
  mocks.claim.mockResolvedValue({account:{id:"account",user_id:"owner",transport:"gmail_api",provider:"gmail"},leaseId:"lease"});
  mocks.from.mockImplementation(()=>query({data:{id:"attempt"},error:null}));
  mocks.adapter.mockResolvedValue({send:mocks.send,close:mocks.close});mocks.send.mockResolvedValue({id:"receipt",accepted:true});mocks.post.mockResolvedValue({status:"request_sent"});
 });
 it("sends only from the source account with stored single-recipient fields",async()=>{
  expect(await requestMailingListUnsubscribe("owner",id)).toEqual({id,status:"request_sent",method:"email"});
  expect(mocks.rpc).toHaveBeenCalledWith("om_mailing_list_sources",{p_user_id:"owner",p_account_id:null});
  expect(mocks.claim).toHaveBeenCalledWith("owner","account");
  expect(mocks.send).toHaveBeenCalledWith({to:["leave@example.com"],cc:[],bcc:[],subject:"remove",text:"please",references:[],attachments:[]});
  expect(mocks.release).toHaveBeenCalledWith(expect.objectContaining({id:"account"}),"lease");
 });
 it("a foreign/unknown list identifier cannot acquire any account or send",async()=>{
  await expect(requestMailingListUnsubscribe("owner","f".repeat(64))).rejects.toThrow("not found");expect(mocks.claim).not.toHaveBeenCalled();expect(mocks.send).not.toHaveBeenCalled();
 });
 it("blocks a duplicate pending, sent or unknown request before sending",async()=>{
  mocks.from.mockReturnValue(query({data:null,error:{code:"23505"}}));
  await expect(requestMailingListUnsubscribe("owner",id)).rejects.toThrow("already exists");expect(mocks.send).not.toHaveBeenCalled();expect(mocks.release).toHaveBeenCalled();
 });
 it("marks uncertain provider delivery unknown and preserves duplicate protection",async()=>{
  mocks.send.mockRejectedValue(new Error("socket closed"));
  expect(await requestMailingListUnsubscribe("owner",id)).toEqual({id,status:"unknown",reason:"provider",method:"email"});
 });
 it("records a failure before provider setup or network transmission",async()=>{
  mocks.adapter.mockRejectedValue(new Error("credentials"));
  expect(await requestMailingListUnsubscribe("owner",id)).toEqual({id,status:"failed",reason:"account",method:"email"});expect(mocks.send).not.toHaveBeenCalled();
 });
 it("checks account connection/lease before recording an external action",async()=>{
  mocks.claim.mockRejectedValue(new Error("disconnected"));
  await expect(requestMailingListUnsubscribe("owner",id)).rejects.toThrow("disconnected");expect(mocks.from).not.toHaveBeenCalled();
 });
 it("records confirmation only for the identified owner's matching attempt",async()=>{
  const attemptId="89f336fe-d2bf-4ec6-9be9-f93e67bcd143";
  const attempt=query({data:{id:attemptId},error:null});
  mocks.from.mockReturnValue(attempt);
  expect(await confirmMailingListUnsubscribe("owner",id,attemptId)).toEqual({id,status:"confirmed"});
  expect(attempt.eq).toHaveBeenCalledWith("id",attemptId);
  expect(attempt.eq).toHaveBeenCalledWith("user_id","owner");
  expect(attempt.eq).toHaveBeenCalledWith("account_id","account");
  expect(attempt.eq).toHaveBeenCalledWith("list_key","id:news.example.com");
  expect(attempt.in).toHaveBeenCalledWith("status",["request_sent","unknown","failed"]);
  expect(attempt.is).toHaveBeenCalledWith("confirmed_at",null);
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it("scan writes and checkpoint commit carry current owner, lease and generation",async()=>{
  mocks.claim.mockResolvedValue({account:{id:"account",user_id:"owner",transport:"gmail_api",provider:"gmail",generation:3},leaseId:"lease"});
  mocks.from.mockReturnValue(query({data:{cursor:{page:"saved"}},error:null}));
  const batch=vi.fn().mockResolvedValue({items:[{id:"old",sender:"News",receivedAt:"2020-01-01",messageHeaderId:"<old>",metadata:source.metadata}],cursor:{page:"next"},complete:false});
  mocks.adapter.mockResolvedValue({mailingListBatch:batch,close:mocks.close});mocks.rpc.mockResolvedValue({error:null});
  await processMailingListScan("owner","account");expect(batch).toHaveBeenCalledWith({page:"saved"});
  expect(mocks.rpc).toHaveBeenCalledWith("om_commit_mailing_list_scan",expect.objectContaining({p_user_id:"owner",p_account_id:"account",p_generation:3,p_lease_id:"lease",p_cursor:{page:"next"},p_inspected:1,p_complete:false}));
 });
 it("automatically returns confirmed status after matching synced confirmation mail on page load",async()=>{
  mocks.accounts.mockResolvedValue([{id:"account",email:"reader@example.org",transport:"gmail_api",status:"connected"}]);
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com"}],error:null}));
  const attempt={id:"attempt",account_id:"account",list_key:source.list_key,status:"request_sent",created_at:"2026-11-07T00:00:00Z",updated_at:"2026-11-07T00:00:01Z",confirmed_at:null,sender_confirmed_at:null};
  let attemptReads=0;
  mocks.from.mockImplementation(table=>{
   if(table==="email_mailing_list_attempts")return query({data:attemptReads++===0?[attempt]:{id:"attempt"},error:null});
   if(table==="email_messages")return query({data:[{id:"confirmation",sender:"news@example.com",recipients:["reader@example.org"],subject:"Unsubscribe confirmation",text_body:"You have been unsubscribed.",received_at:"2026-11-07T01:00:00Z",mailing_list_metadata:{listId:source.list_id,authentication:"mx.google.com; dmarc=pass header.from=example.com"}}],error:null});
   return query({data:[],error:null});
  });
  const result=await getMailingLists("owner");
  expect(result.lists).toHaveLength(1);
  expect(result.lists[0].status).toBe("confirmed");
  expect(result.lists[0].attempt?.canConfirm).toBe(false);
  expect(mocks.send).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
 });
 it("blocks the stored exact sender for the authenticated owner without sending or modifying mail",async()=>{
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"News <NEWS@example.com>"}],error:null}));
  expect(await setMailingListSenderBlocked("owner",id,true)).toEqual({id,senderBlocked:true});
  expect(mocks.rules).toHaveBeenCalledWith("owner");
  expect(mocks.createRule).toHaveBeenCalledWith("owner",null,{matchType:"exact_sender",matchValue:"news@example.com",action:"always_spam",source:"user_explicit"});
  expect(mocks.claim).not.toHaveBeenCalled();expect(mocks.send).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
 });
 it("rejects foreign IDs and unreliable sender identities before writing rules",async()=>{
  await expect(setMailingListSenderBlocked("owner","f".repeat(64),true)).rejects.toThrow("not found");
  await expect(setMailingListSenderBlocked("owner",id,true)).rejects.toThrow("reliable email address");
  await expect(setMailingListSenderBlocked("owner","https://evil.example",true)).rejects.toThrow("Invalid mailing list");
  expect(mocks.createRule).not.toHaveBeenCalled();expect(mocks.updateRule).not.toHaveBeenCalled();
 });
 it("reuses a disabled or expired owned block rather than creating duplicates",async()=>{
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com"}],error:null}));
  mocks.rules.mockResolvedValue([{id:"owned-rule",matchType:"exact_sender",matchValue:"news@example.com",action:"always_spam",enabled:false,expiresAt:"2020-01-01"}]);
  await setMailingListSenderBlocked("owner",id,true);
  expect(mocks.updateRule).toHaveBeenCalledWith("owner","owned-rule",{enabled:true,expiresAt:null});
  expect(mocks.createRule).not.toHaveBeenCalled();
 });
 it("unblocks only matching global sender spam rules and leaves other policy intact",async()=>{
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com"}],error:null}));
  const block={id:"block",matchType:"exact_sender",matchValue:"news@example.com",action:"always_spam",enabled:true};
  mocks.rules.mockResolvedValue([block,{...block,id:"other",matchValue:"other@example.com"},{...block,id:"scope",scopeLabelId:"category"},{...block,id:"domain",matchType:"authenticated_domain"},{...block,id:"safe",action:"never_spam"}]);
  await setMailingListSenderBlocked("owner",id,false);
  expect(mocks.updateRule).toHaveBeenCalledTimes(1);
  expect(mocks.updateRule).toHaveBeenCalledWith("owner","block",{enabled:false});
  expect(mocks.createRule).not.toHaveBeenCalled();
 });
 it("recovers a concurrent duplicate rule insert",async()=>{
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com"}],error:null}));
  mocks.rules.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:"winner",matchType:"exact_sender",matchValue:"news@example.com",action:"always_spam",enabled:true}]);
  mocks.createRule.mockRejectedValueOnce(new Error("duplicate"));
  await setMailingListSenderBlocked("owner",id,true);
  expect(mocks.updateRule).toHaveBeenCalledWith("owner","winner",{enabled:true,expiresAt:null});
 });
 it("reports failed rule writes",async()=>{
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com"}],error:null}));
  mocks.createRule.mockRejectedValueOnce(new Error("offline"));
  await expect(setMailingListSenderBlocked("owner",id,true)).rejects.toThrow("offline");
 });
 it("shows persisted block state separately from unsubscribe state",async()=>{
  mocks.accounts.mockResolvedValue([{id:"account",email:"reader@example.org",transport:"gmail_api",status:"connected"}]);
  mocks.rpc.mockReturnValue(query({data:[{...source,sender:"news@example.com",metadata:{},list_id:null}],error:null}));
  mocks.from.mockReturnValue(query({data:[],error:null}));
  mocks.rules.mockResolvedValue([{id:"block",matchType:"exact_sender",matchValue:"news@example.com",action:"always_spam",enabled:true}]);
  const result=await getMailingLists("owner");
  expect(result.lists[0]).toMatchObject({action:"unavailable",status:"detected",canBlockSender:true,senderBlocked:true});
 });
 it("loads only the owned list/account's last-30-day incoming messages and deduplicates metadata/legacy matches",async()=>{
  const row={id:"message-a",subject:"Newsletter",sender:"news@example.com",received_at:"2026-11-07T00:00:00Z",list_id:source.list_id,list_unsubscribe:null,mailing_list_metadata:{listId:source.list_id},text_body:"unsubscribe"};
  const q=query({data:[row,{...row,id:"wrong-list",mailing_list_metadata:{listId:"other.example.com"}},{...row,id:"no-evidence",list_id:null,list_unsubscribe:null,text_body:"Hello"}],error:null});
  mocks.from.mockReturnValue(q);
  expect(await getMailingListActivity("owner",id)).toEqual({messages:[{id:row.id,subject:row.subject,sender:row.sender,receivedAt:row.received_at}]});
  expect(q.eq).toHaveBeenCalledWith("user_id","owner");expect(q.eq).toHaveBeenCalledWith("account_id","account");
  expect(q.eq).toHaveBeenCalledWith("direction","incoming");expect(q.not).toHaveBeenCalledWith("triage_disposition","in","(spam,trash)");
  expect(q.gte).toHaveBeenCalledWith("received_at",expect.any(String));
  expect(q.ilike).toHaveBeenCalledWith("mailing_list_metadata->>listId",source.list_id);
  expect(q.range).toHaveBeenCalledWith(0,49);
  expect(mocks.send).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
 });
 it("uses the exact sender key for headerless subscriptions without mixing other lists",async()=>{
  const senderSource={...source,sender:"News <news@example.com>",list_id:null,list_key:"sender:news@example.com"};
  const senderId=createHash("sha256").update("account:"+senderSource.list_key).digest("hex");
  mocks.rpc.mockReturnValue(query({data:[senderSource],error:null}));
  const row={id:"message",subject:"Mail",sender:"News <news@example.com>",received_at:"2026-11-07T00:00:00Z",list_id:null,list_unsubscribe:"<mailto:leave@example.com>",mailing_list_metadata:null,text_body:""};
  mocks.from.mockReturnValue(query({data:[row,{...row,id:"other",sender:"other-news@example.com"},{...row,id:"list",list_id:"other-list"}],error:null}));
  expect((await getMailingListActivity("owner",senderId)).messages.map(row=>row.id)).toEqual(["message"]);
 });
 it("returns a next offset for a full bounded candidate page",async()=>{
  const row={id:"message",subject:"Mail",sender:source.sender,received_at:"2026-11-07",list_id:source.list_id,list_unsubscribe:null,mailing_list_metadata:null,text_body:""};
  const q=query({data:Array.from({length:50},(_,i)=>({...row,id:"message-"+i})),error:null});mocks.from.mockReturnValue(q);
  expect((await getMailingListActivity("owner",id,50)).nextOffset).toBe(100);expect(q.range).toHaveBeenCalledWith(50,99);
 });
 it("rejects foreign activity IDs, invalid offsets and read failures",async()=>{
  await expect(getMailingListActivity("owner","f".repeat(64))).rejects.toThrow("not found");
  for(const offset of [-1,1.5,100001,NaN])await expect(getMailingListActivity("owner",id,offset)).rejects.toThrow("Invalid mailing-list activity");
  expect(mocks.from).not.toHaveBeenCalled();
  mocks.from.mockReturnValue(query({data:null,error:{message:"offline"}}));
  await expect(getMailingListActivity("owner",id)).rejects.toThrow("Unable to load mailing-list messages");
 });

 it.each([
  {oneClickVerified:true,status:"detected",reason:null,action:"one_click"},
  {oneClickVerified:false,status:"detected",reason:null,action:"email"},
  {oneClickVerified:true,status:"request_sent",reason:null,action:"one_click"},
  {oneClickVerified:true,status:"unknown",reason:"provider",action:"one_click"},
  {oneClickVerified:true,status:"failed",reason:"destination",action:"one_click"},
 ])("exposes sender pages independently of automatic method and attempt status: %j",async({oneClickVerified,status,reason,action})=>{
  mocks.accounts.mockResolvedValue([{id:"account",email:"reader@example.org",transport:"gmail_api",status:"connected"}]);
  mocks.rpc.mockReturnValue(query({data:[{...source,metadata:{...source.metadata,oneClickVerified,unsubscribe:"<https://sender.example/unsubscribe>, <mailto:leave@example.com>"}}],error:null}));
  mocks.from.mockImplementation(table=>query({data:table==="email_mailing_list_attempts"&&status!=="detected"?[{id:"attempt",account_id:"account",list_key:source.list_key,status,failure_reason:reason,created_at:new Date().toISOString(),updated_at:new Date().toISOString()}]:[],error:null}));
  const row=(await getMailingLists("owner")).lists[0];
  expect(row.action).toBe(action);
  expect(row.status).toBe(status);
  expect(row.manualUrl).toBe(reason==="destination"?undefined:"https://sender.example/unsubscribe");
  expect(mocks.send).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
 });
});
