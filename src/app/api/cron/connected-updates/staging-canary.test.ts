// @vitest-environment node
import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { NextRequest } from "next/server";
import webpush from "web-push";
import { expect, it, vi } from "vitest";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { registerWebDevice } from "@/lib/server/updates-notifications";
import { POST } from "./route";

const fixture=vi.hoisted(()=>({origin:"",model:vi.fn(() => { throw new Error("CANARY_MODEL_BLOCKED"); })}));
vi.mock("@/lib/server/agent-invocation",()=>({resolveAgentInvocation:fixture.model}));
vi.mock("web-push",async importOriginal=>{
 const original = await importOriginal<{ default: typeof import("web-push") }>();
 const api = original.default;
 return {default:{
  ...api,
  sendNotification:async(...[subscription, payload, options]:Parameters<typeof api.sendNotification>)=>{
   assert(payload != null, "Expected an encrypted briefing payload");
   const details=api.generateRequestDetails(subscription,payload,options);
   const endpoint=new URL(details.endpoint);
   if(endpoint.origin!=="https://updates.push.services.mozilla.com"||!endpoint.pathname.startsWith("/canary/"))
    throw new Error("CANARY_PUSH_TARGET_BLOCKED");
   const reply=await fetch(fixture.origin+endpoint.pathname,{
    method:"POST",headers:new Headers(details.headers as Record<string,string>),
    body:new Uint8Array(details.body),redirect:"error",
   });
   if(reply.status!==201)throw new Error("CANARY_PUSH_RECEIVER_REJECTED");
   return {statusCode:201,body:"",headers:{}};
  },
 }};
});

type Subscription=Parameters<typeof registerWebDevice>[1];
type Delivery={messageId:string;url:string;locale:string;receivedAt?:number};
const ece=createRequire(import.meta.url)("http_ece") as {
 decrypt(body:Buffer,options:{privateKey:ReturnType<typeof createECDH>;authSecret:Buffer;version:string}):Buffer;
};
const preferences={sources:["task"],notifications:"all",quietStart:"00:00",quietEnd:"00:00"};
const cronPath="/api/cron/connected-updates";

async function listen(handler:(req:IncomingMessage,res:ServerResponse)=>Promise<void>){
 const server=createServer((req,res)=>{
  void handler(req,res).catch(error=>{
   res.statusCode=500;
   res.end(error instanceof Error?error.message:"Canary request failed");
  });
 });
 server.listen(0,"127.0.0.1");
 await once(server,"listening");
 const addr=server.address();
 if(!addr||typeof addr==="string")throw new Error("CANARY_LISTENER_UNAVAILABLE");
 return {server,origin:"http://127.0.0.1:"+addr.port};
}

it.runIf(process.env.OM_CANARY_ISOLATED==="true")("stages admission, briefing, transport receipt, cutover and rollback without inference",async()=>{
 const rest=new URL(process.env.OM_CANARY_POSTGREST!);
 expect(rest.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
 expect(process.env.OM_CANARY_CRON).toMatch(/^[0-9a-f]{48}$/);
 const jwt=process.env.OM_CANARY_JWT!;
 const secret=process.env.OM_CANARY_CRON!;
 const vapid=webpush.generateVAPIDKeys();
 const originalFetch=globalThis.fetch;
 const allowed=new Set([rest.origin]);
 const devices=new Map<string,{privateKey:ReturnType<typeof createECDH>;authSecret:Buffer}>();
 const received:Delivery[]=[];
 let rejectedEgress=0;
 const relay=await listen(async(req,res)=>{
  const url=new URL(req.url??"/","http://localhost");
  const body=await Array.fromAsync(req);
  const payload=Buffer.concat(body);
  if(url.pathname.startsWith("/rest/v1/")){
   const headers=new Headers();
   for(const [key,value] of Object.entries(req.headers)){
    if(typeof value==="string"&&!["host","connection","transfer-encoding","content-length"].includes(key))headers.set(key,value);
   }
   const reply=await originalFetch(rest.origin+url.pathname.slice("/rest/v1".length)+url.search,{
    method:req.method,headers,body:payload.length?new Uint8Array(payload):undefined,redirect:"error",
   });
   res.statusCode=reply.status;
   for(const [key,value] of reply.headers)if(!["connection","transfer-encoding","content-length"].includes(key))res.setHeader(key,value);
   res.end(Buffer.from(await reply.arrayBuffer()));
   return;
  }
  const device=devices.get(url.pathname);
  if(!device){res.statusCode=404;res.end();return;}
  expect(req.headers["content-encoding"]).toBe("aes128gcm");
  expect(req.headers.authorization).toMatch(/^vapid /i);
  const message=JSON.parse(ece.decrypt(payload,{...device,version:"aes128gcm"}).toString()) as Delivery;
  received.push({...message,receivedAt:Date.now()});
  res.statusCode=201;
  res.end();
 });
 allowed.add(relay.origin);
 fixture.origin=relay.origin;
 const app=await listen(async(req,res)=>{
  if(req.method!=="POST"||!req.url?.startsWith(cronPath)){res.statusCode=404;res.end();return;}
  const reply=await POST(new NextRequest("http://localhost"+req.url,{method:"POST",headers:{
   authorization:req.headers.authorization??"",
  }}));
  res.statusCode=reply.status;
  res.setHeader("Content-Type","application/json");
  res.end(await reply.text());
 });
 allowed.add(app.origin);
 vi.stubGlobal("fetch",((input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(!allowed.has(url.origin)){
   rejectedEgress++;
   throw new Error("CANARY_OUTBOUND_BLOCKED");
  }
  return originalFetch(input,{...init,redirect:"error"});
 }) as typeof fetch);
 for(const [key,value] of Object.entries({
  SUPABASE_URL:relay.origin,SUPABASE_SERVICE_ROLE_KEY:jwt,
  ALBARQUE_CRON_SECRET:secret,CRON_SECRET:"",ALBARQUE_AGENT_RUNTIME:"native",
  ALBARQUE_RUNTIME_URL:relay.origin+"/model-blocked",ALBARQUE_RUNTIME_TOKEN:"fixture-never-sent",
  ALBARQUE_CONNECTED_UPDATES:"on",ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT:"true",
  ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY:"true",ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS:"false",
  ALBARQUE_MULTI_ACCOUNT_EMAIL:"true",ALBARQUE_ENCRYPTION_KEY:randomBytes(32).toString("base64"),
  ALBARQUE_VAPID_PUBLIC_KEY:vapid.publicKey,ALBARQUE_VAPID_PRIVATE_KEY:vapid.privateKey,
  ALBARQUE_VAPID_SUBJECT:"mailto:canary@example.test",ALBARQUE_FCM_SERVICE_ACCOUNT:"",
 }))vi.stubEnv(key,value);

 const db=createSupabaseAdmin();
 async function read<T>(query:PromiseLike<{data:T;error:unknown}>){
  const {data,error}=await query;
  if(error)throw new Error(JSON.stringify(error));
  return data;
 }
 async function readRow<T>(query: PromiseLike<{ data: T; error: unknown }>) {
  const data = await read(query);
  assert(data !== null, "Expected a staging fixture row");
  return data;
 }
 async function invoke(scope?:string,expected=200,auth=true){
  const response=await fetch(app.origin+cronPath+(scope?"?scope="+scope:""),{
   method:"POST",headers:auth?{Authorization:"Bearer "+secret}:{},signal:AbortSignal.timeout(10000),
  });
  const json=await response.json();
  expect(response.status,JSON.stringify(json)).toBe(expected);
  return json;
 }
 async function createOwner(sourceTypes:string[]=["task"],isDue=false){
  const id=randomUUID();
  await read(db.rpc("om_canary_owner",{p_owner:id}));
  const conversation=await readRow(db.from("manager_conversations").insert({user_id:id}).select("id").single());
  await read(db.from("manager_proactive_settings").insert({user_id:id,conversation_id:conversation.id,
   watch_after:new Date(Date.now()-3600_000).toISOString(),connected_scanned_at:isDue?null:new Date().toISOString(),
   connected_preferences:{...preferences,sources:sourceTypes}}));
  await read(db.from("workspace_settings").insert({user_id:id,ai_access_started_at:new Date(Date.now()-86400_000).toISOString(),
   email_smart_matching_enabled:true,email_matching_status:"active",email_entitlement_source:"grandfathered_alpha"}));
  return id;
 }
 async function insertTask(owner:string,status="done"){
  const id=randomUUID(),at=Date.now();
  await read(db.from("workspace_tasks").insert({id,user_id:owner,status,title:"Synthetic staging task"}));
  const candidate=await readRow(db.from("manager_update_candidates").select("id,status,version,source_id,created_at")
   .eq("user_id",owner).eq("source_id",id).single());
  return {candidate,at,latency:Date.now()-at};
 }
 async function addDevice(owner:string){
  const privateKey=createECDH("prime256v1");
  const publicKey=privateKey.generateKeys().toString("base64url"), authSecret=randomBytes(16);
  const pathname="/canary/"+randomUUID();
  devices.set(pathname,{privateKey,authSecret});
  const subscription:Subscription={endpoint:"https://updates.push.services.mozilla.com"+pathname,
   keys:{auth:authSecret.toString("base64url"),p256dh:publicKey}};
  await registerWebDevice(owner,subscription,db);
 }
 async function claimFixture(owner:string){
  const {candidate}=await insertTask(owner,"open");
  const result=await read(db.rpc("om_dispatch_connected_assessments",{p_limit:1,p_normal_limit:6,p_backfill_limit:2}));
  expect(result.jobs[0].id).toBe(candidate.id);
  return result.jobs[0];
 }
 async function finishFixture(job:{id:string;source_id:string;version:string;lease_token:string}){
  const result=await read(db.rpc("om_finish_connected_update",{
   p_id:job.id,p_token:job.lease_token,p_multi:true,p_shadow:false,
   p_sources:[{type:"task",id:job.source_id,version:job.version}],
   p_assessment:{decision:"surface",summary:"Canary briefing",nextStep:"Review the synthetic task",urgent:false,
    importance:{category:"commitment",situationKey:job.id,changeKey:job.version,consequence:"Local fixture",evidence:"Local fixture"}},
  }));
  expect(result).toBe("saved");
  const finding=await readRow(db.from("manager_update_findings").select("id,publish_after").eq("candidate_id",job.id).single());
  expect(Date.parse(finding.publish_after)).toBeGreaterThan(Date.now());
  expect(new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"}).format(new Date(finding.publish_after))).toBe("09:00");
  return finding.id;
 }
 async function releaseFixture(finding:string,fast:boolean){
  const due=Date.now()+2000;
  await read(db.from("manager_update_findings").update({publish_after:new Date(due).toISOString()}).eq("id",finding));
  const before=received.length;
  await delay(Math.max(0,due-Date.now()));
  const pub=await invoke(fast?"publication":undefined);
  expect(fast?pub.publication.published:pub.updates.published).toBe(1);
  const published=await readRow(db.from("manager_update_findings").select("delivered_message_id").eq("id",finding).single());
  const message=await readRow(db.from("manager_conversation_messages").select("created_at,metadata").eq("id",published.delivered_message_id).single());
  expect(message.metadata.updateFinding.id).toBe(finding);
  if(fast)expect((await invoke("notifications")).notifications.processed).toBe(1);
  const push=await readRow(db.from("manager_update_notifications").select("status,message_id").eq("message_id",published.delivered_message_id).single());
  expect(push.status).toBe("sent");
  expect(received).toHaveLength(before+1);
  expect(received.at(-1)).toMatchObject({
   messageId:push.message_id,url:"/updates?message="+push.message_id,locale:"en",
  });
  if(fast){await invoke("publication");await invoke("notifications");}
  else await invoke();
  expect(received).toHaveLength(before+1);
  return {dueToPublicationMs:Date.parse(message.created_at)-due,publishToReceiptMs:received.at(-1)!.receivedAt!-Date.parse(message.created_at)};
 }

 try{
  await invoke(undefined,401,false);
  await invoke("publication",409);
  const fastOwner=await createOwner();
  const rollbackOwner=await createOwner();
  const legacyTask=await insertTask(fastOwner);
  expect((await invoke("assessment")).assessment.processed).toBe(1);
  vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS","true");
  const fastTask=await insertTask(fastOwner);
  expect(fastTask.latency).toBeLessThan(300_000);
  expect((await invoke("assessment")).assessment.processed).toBe(1);
  const done=await read(db.from("manager_update_candidates").select("status,assessment").eq("id",fastTask.candidate.id).single());
  expect(done).toMatchObject({status:"succeeded",assessment:{reason:"canonical_task_completed"}});

  const mailbox=await createOwner(["email"],true);
  const account=randomUUID(), mail=randomUUID();
  await read(db.from("email_accounts").insert({id:account,user_id:mailbox,provider:"gmail",status:"connected",enabled:true,ai_enabled:true,automation_revision:1}));
  await read(db.from("email_connectors").insert({user_id:mailbox,provider:"gmail",status:"configured"}));
  await read(db.from("connectors").insert({user_id:mailbox,kind:"gmail",enabled_permissions:["email_summary"]}));
  await read(db.from("manager_update_discovery").upsert({
   user_id:mailbox,available_at:new Date(Date.now()+15*60_000).toISOString(),
  }));
  const mailAt=Date.now();
  await read(db.from("email_messages").insert({id:mail,user_id:mailbox,account_id:account,subject:"Fixture reply",
   sender:"fixture@example.test",text_body:"A synthetic inbound message."}));
  const admitted=await readRow(db.from("manager_update_candidates").select("id,created_at").eq("user_id",mailbox).eq("source_id",mail).single());
  expect(admitted.id).toBeTruthy();
  const mailAdmissionMs=Date.now()-mailAt;
  expect(mailAdmissionMs).toBeLessThan(5_000);
  const outgoing=randomUUID(), pausedMail=randomUUID();
  await read(db.from("email_messages").insert({id:outgoing,user_id:mailbox,account_id:account,direction:"outgoing"}));
  // Keep the synthetic mail outside assessment and verify disabled watching.
  await read(db.from("manager_proactive_settings").update({paused:true}).eq("user_id",mailbox));
  await read(db.from("email_messages").insert({id:pausedMail,user_id:mailbox,account_id:account}));
  expect(await read(db.from("manager_update_candidates").select("id").in("source_id",[outgoing,pausedMail]))).toEqual([]);

  await addDevice(fastOwner);
  const current=await finishFixture(await claimFixture(fastOwner));
  expect((await invoke("publication")).publication.published).toBe(0);
  expect((await invoke()).updates.published).toBe(0);
  const fastBriefing=await releaseFixture(current,true);

  await addDevice(rollbackOwner);
  const held=await claimFixture(rollbackOwner);
  const pending=await insertTask(fastOwner);
  vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS","false");
  await invoke("publication",409);
  await invoke("notifications",409);
  expect((await invoke("assessment")).assessment.processed).toBe(1);
  const afterRollback=await readRow(db.from("manager_update_candidates").select("id,status,lease_token,attempts").in("id",[held.id,pending.candidate.id]));
  expect(afterRollback.find(row=>row.id===held.id)).toMatchObject({status:"running",lease_token:held.lease_token,attempts:1});
  expect(afterRollback.find(row=>row.id===pending.candidate.id)).toMatchObject({status:"succeeded",attempts:1});
  const rollbackBriefing=await releaseFixture(await finishFixture(held),false);
  expect(received).toHaveLength(2);

  vi.stubEnv("ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS","true");
  const expired=new Date(Date.now()-60_000).toISOString();
  const abandoned=Array.from({length:41},(_,index)=>({
   user_id:fastOwner,source_id:randomUUID(),source_type:"task",version:"v1",
   status:"running",attempts:index%2===0?3:1,lease_token:randomUUID(),
   lease_expires_at:expired,assessment_inference_started_at:index%2===0?null:expired,
  }));
  await read(db.from("manager_update_candidates").insert(abandoned));
  for(const reaped of [20,20,1,0]){
   expect((await invoke("assessment")).assessment).toMatchObject({processed:0,assessmentMetrics:{attempts:{reaped}}});
  }
  const settled=await readRow(db.from("manager_update_candidates").select("status,last_error").in("source_id",abandoned.map(job=>job.source_id)));
  expect(settled).toHaveLength(41);
  expect(settled.every(job=>job.status==="failed")).toBe(true);
  expect(settled.filter(job=>job.last_error==="UPDATES_ASSESSMENT_OUTCOME_UNCERTAIN")).toHaveLength(20);
  expect(fixture.model).not.toHaveBeenCalled();
  expect(rejectedEgress).toBe(0);
  console.log(JSON.stringify({legacyTaskAdmissionMs:legacyTask.latency,fastTaskAdmissionMs:fastTask.latency,
   mailAdmissionMs,fastBriefing,rollbackBriefing,notificationReceipts:received.length,modelCalls:fixture.model.mock.calls.length,rejectedEgress}));
 }finally{
  await Promise.all([app,relay].map(({server})=>new Promise<void>(resolve=>{
   server.close(()=>resolve()); server.closeAllConnections();
  })));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
 }
},100_000);
