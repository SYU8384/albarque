import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({rows:[] as Record<string,unknown>[],writes:[] as Record<string,unknown>[],audits:[] as Record<string,unknown>[],filters:[] as unknown[],auditError:false,leaseAvailable:true,leases:[] as Array<[string,Record<string,unknown>]>,token:vi.fn()}));
vi.mock("./gmail-inbound",()=>({getGmailAccessToken:mocks.token}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({rpc:async(name:string,args:Record<string,unknown>)=>{mocks.leases.push([name,args]);return {data:name==="om_claim_gmail_sync" ? mocks.leaseAvailable : true,error:null};},from:(table:string)=>{
  let payload:Record<string,unknown>|undefined;let id:string|undefined;
  const query={select:()=>query,eq:(key:string,value:unknown)=>{mocks.filters.push([table,key,value]);if(key==="id")id=String(value);return query;},not:()=>query,is:()=>query,lte:()=>query,gt:()=>query,order:()=>query,limit:()=>query,
    maybeSingle:async()=>({data:{auth_method:"oauth",status:"configured"}}),
    insert:(value:Record<string,unknown>)=>{mocks.audits.push(value);return query;},single:async()=>({data:{id:"audit-1"},error:mocks.auditError?{}:null}),
    update:(value:Record<string,unknown>)=>{payload=value;return query;},
    then:(resolve:(value:unknown)=>unknown)=>{
      if(table==="audit_events")return Promise.resolve(resolve({error:null}));
      if(payload){mocks.writes.push(payload);return Promise.resolve(resolve({data:mocks.rows.filter(row=>row.id===id).map(row=>({...row,...payload}))}));}
      return Promise.resolve(resolve({data:mocks.rows}));
    }};return query;
}})}));
import {protectedSenderDigest,recoveredSender,recoverGmailSenderNames} from "./gmail-sender-recovery";
const row={id:"message-1",user_id:"owner",sender:"daichi@example.com",gmail_message_id:"gmail-1",normalized_from_email:"daichi@example.com",is_read:false,pinned:true};
const source={id:"gmail-1",payload:{headers:[{name:"From",value:"Daichi Morita <daichi@example.com>"}]}};
describe("Gmail sender recovery",()=>{
 beforeEach(()=>{mocks.rows=[{...row}];mocks.writes=[];mocks.audits=[];mocks.filters=[];mocks.auditError=false;mocks.leaseAvailable=true;mocks.leases=[];mocks.token.mockResolvedValue("private-token");vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify(source))));});
 it("requires matching Gmail ID, normalized address, and address-only stored sender",()=>{
  expect(recoveredSender(row,source)).toBe('"Daichi Morita" <daichi@example.com>');
  expect(recoveredSender(row,{...source,id:"foreign"})).toBeNull();
  expect(recoveredSender({...row,normalized_from_email:"other@example.com"},source)).toBeNull();
  expect(recoveredSender({...row,sender:"Existing <daichi@example.com>"},source)).toBeNull();
  expect(recoveredSender(row,{...source,payload:{headers:[{name:"From",value:"Other <other@example.com>"}]}})).toBeNull();
 });
 it("audits first, writes only sender, and scopes every read and update to the signed-in owner",async()=>{
  const result=await recoverGmailSenderNames("owner");
  expect(result).toMatchObject({updated:1,scanned:1,done:true,auditId:"audit-1",conflicts:0});
  expect(mocks.writes).toEqual([{sender:'"Daichi Morita" <daichi@example.com>'}]);
  expect(mocks.audits[0]).toMatchObject({user_id:"owner",action:"gmail_sender_recovery"});
  expect(mocks.filters.filter(filter=>JSON.stringify(filter).includes('"user_id"'))).toHaveLength(4);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("format=metadata&metadataHeaders=From"),expect.anything());
 });
 it("skips existing names without fetching Gmail",async()=>{mocks.rows=[{...row,sender:"Existing <daichi@example.com>"}];expect(await recoverGmailSenderNames("owner")).toMatchObject({alreadyNamed:1,updated:0});expect(fetch).not.toHaveBeenCalled();});
 it("keeps unavailable Gmail messages unchanged",async()=>{vi.mocked(fetch).mockResolvedValue(new Response(null,{status:404}));expect(await recoverGmailSenderNames("owner")).toMatchObject({unavailable:1,updated:0});expect(mocks.writes).toEqual([]);});
 it("fails closed before writes when source access or audit storage fails",async()=>{
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:403}));await expect(recoverGmailSenderNames("owner")).rejects.toThrow("denied");expect(mocks.writes).toEqual([]);
  mocks.auditError=true;await expect(recoverGmailSenderNames("owner")).rejects.toThrow("receipt");expect(mocks.writes).toEqual([]);
 });
 it("retries Gmail 403 rate limits without treating them as authorization loss",async()=>{
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({error:{errors:[{reason:"userRateLimitExceeded"}]}}),{status:403}));
  expect(await recoverGmailSenderNames("owner")).toMatchObject({updated:1,done:true});
  expect(fetch).toHaveBeenCalledTimes(2);
 });
 it("recovers legacy imports only after unique RFC Message-ID and address validation",async()=>{
  mocks.rows=[{...row,gmail_message_id:null,message_id:"<original@example.com>"}];
  const legacySource={...source,payload:{headers:[...source.payload.headers,{name:"Message-ID",value:"<original@example.com>"}]}};
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({messages:[{id:"gmail-1"}]}))).mockResolvedValueOnce(new Response(JSON.stringify(legacySource)));
  expect(await recoverGmailSenderNames("owner")).toMatchObject({updated:1});
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("rfc822msgid%3Aoriginal%40example.com"),expect.anything());
  expect(recoveredSender(mocks.rows[0] as typeof row,source)).toBeNull();
  expect(recoveredSender({...row,gmail_message_id:null,message_id:"<foreign@example.com>"},legacySource)).toBeNull();
 });
 it("leaves ambiguous legacy matches unchanged",async()=>{
  mocks.rows=[{...row,gmail_message_id:null,message_id:"<original@example.com>"}];
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({messages:[{id:"a"},{id:"b"}]})));
  expect(await recoverGmailSenderNames("owner")).toMatchObject({updated:0,conflicts:1});expect(mocks.writes).toEqual([]);
 });
 it("keeps paging after a complete batch of previously recovered names",async()=>{
  mocks.rows=Array.from({length:50},(_,index)=>({...row,id:`message-${index}`,sender:"Existing <daichi@example.com>"}));
  expect(await recoverGmailSenderNames("owner")).toMatchObject({scanned:50,alreadyNamed:50,updated:0,done:false,nextCursor:"message-49"});
  expect(fetch).not.toHaveBeenCalled();
 });
 it("coordinates with normal sync and releases only its own lease after success or failure",async()=>{
  await recoverGmailSenderNames("owner");
  expect(mocks.leases.map(([name])=>name)).toEqual(["om_claim_gmail_sync","om_release_gmail_sync"]);
  expect(mocks.leases[0][1]).toMatchObject({p_user_id:"owner",p_lease_seconds:75});
  expect(mocks.leases[1][1].p_lease_token).toBe(mocks.leases[0][1].p_lease_token);
  mocks.leases=[];vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:403}));
  await expect(recoverGmailSenderNames("owner")).rejects.toThrow("denied");
  expect(mocks.leases.map(([name])=>name)).toEqual(["om_claim_gmail_sync","om_release_gmail_sync"]);
 });
 it("waits without calling Gmail or releasing another job's lease when sync is busy",async()=>{
  mocks.leaseAvailable=false;await expect(recoverGmailSenderNames("owner")).rejects.toThrow("using this mailbox");
  expect(fetch).not.toHaveBeenCalled();expect(mocks.leases.map(([name])=>name)).toEqual(["om_claim_gmail_sync"]);
 });
 it("protects all stored fields except sender in receipts",()=>{expect(protectedSenderDigest(row)).toBe(protectedSenderDigest({...row,sender:"New name"}));expect(protectedSenderDigest(row)).not.toBe(protectedSenderDigest({...row,is_read:true}));});
});
