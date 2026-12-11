import {expiredScheduleFinding} from "@/lib/updates-schedule";
import {evidencePacketCurrent,type EmailEvidencePacket} from "./email-evidence";
import {updatesEmailExclusion} from "@/lib/updates-promotions";
import { createHash, createSign, randomBytes } from "node:crypto";
import webpush from "web-push";
import { quietUntil, updatesMode, updatesOutputLanguage } from "@/lib/updates-policy";
import { encryptSecret, decryptSecret } from "./secret-crypto";
import { connectedSettings, updateData } from "./connected-update-source";
import { createSupabaseAdmin } from "./supabase-admin";
type DB=ReturnType<typeof createSupabaseAdmin>;
export const deviceHash=(value:string)=>createHash("sha256").update(value).digest("hex");
export function validWebSubscription(value:unknown):value is webpush.PushSubscription {
 if(!value||typeof value!=="object")return false;
 const s=value as webpush.PushSubscription;
 try {
  const u=new URL(s.endpoint);
  const allowed=u.hostname==="fcm.googleapis.com"||u.hostname==="web.push.apple.com"||u.hostname==="updates.push.services.mozilla.com"||u.hostname.endsWith(".notify.windows.com");
  return allowed&&u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&s.endpoint.length<=2048&&/^[\w-]{80,150}$/.test(s.keys?.p256dh??"")&&/^[\w-]{20,30}$/.test(s.keys?.auth??"");
 }catch{return false;}
}
/** A notification shown by the operating system through the desktop app. */
export type DesktopNotification={title:string;body:string;url:string};
type DesktopGlobal=typeof globalThis&{__albarqueDesktop?:{notify(notification:DesktopNotification):void}};
/** Set by desktop/server.mjs, which forwards notifications to the app's main process. */
export const desktopNotifier=()=>(globalThis as DesktopGlobal).__albarqueDesktop?.notify;
export function pushReadiness() {
 return {webpush:Boolean(process.env.ALBARQUE_VAPID_PUBLIC_KEY&&process.env.ALBARQUE_VAPID_PRIVATE_KEY&&process.env.ALBARQUE_VAPID_SUBJECT),
 fcm:Boolean(process.env.ALBARQUE_FCM_SERVICE_ACCOUNT),desktop:Boolean(desktopNotifier()),publicKey:process.env.ALBARQUE_VAPID_PUBLIC_KEY??null};
}
/**
 * The desktop app is the user's one device: there is no address to keep
 * secret, so the row only marks it as a notification target.
 */
export async function registerDesktopDevice(userId:string,db:DB=createSupabaseAdmin()) {
 const hash=deviceHash("desktop:"+userId);
 // Where this system can't show notifications, the device is switched off, so its jobs end
 // (canceled) instead of waiting for a notifier that will never come.
 const active=Boolean(desktopNotifier());
 const values={transport:"desktop",encrypted_address:"desktop",active,updated_at:new Date().toISOString()};
 const existing=await updateData<{id:string}>(db.from("manager_update_devices").select("id").eq("user_id",userId).eq("address_hash",hash).maybeSingle());
 if(!active)return existing?updateData(db.from("manager_update_devices").update(values).eq("user_id",userId).eq("address_hash",hash).select("id").single()):null;
 if(existing)return updateData(db.from("manager_update_devices").update(values).eq("user_id",userId).eq("address_hash",hash).select("id").single());
 return updateData(db.from("manager_update_devices").insert({...values,user_id:userId,address_hash:hash}).select("id").single());
}
export async function registerWebDevice(userId:string,subscription:webpush.PushSubscription,db:DB=createSupabaseAdmin()) {
 const hash=deviceHash("webpush:"+subscription.endpoint);
 const existing=await updateData<{user_id:string}>(db.from("manager_update_devices").select("user_id").eq("address_hash",hash).maybeSingle());
 if(existing && existing.user_id!==userId)throw new Error("DEVICE_BELONGS_TO_ANOTHER_ACCOUNT");
 const values={transport:"webpush",encrypted_address:encryptSecret(JSON.stringify(subscription)),active:true,updated_at:new Date().toISOString()};
 if(existing)return updateData(db.from("manager_update_devices").update(values).eq("user_id",userId).eq("address_hash",hash).select("id").single());
 return updateData(db.from("manager_update_devices").insert({...values,user_id:userId,address_hash:hash}).select("id").single());
}
export async function createAndroidEnrollment(userId:string,db:DB=createSupabaseAdmin()) {
 const secret=randomBytes(32).toString("base64url");
 const e=await updateData<{id:string}>(db.from("manager_update_enrollments").insert({user_id:userId,secret_hash:deviceHash(secret),expires_at:new Date(Date.now()+5*60000).toISOString()}).select("id").single());
 if(!e)throw new Error("ENROLLMENT_UNAVAILABLE");
 return {id:String(e.id),secret};
}
async function fcmAccessToken() {
 const sa=JSON.parse(process.env.ALBARQUE_FCM_SERVICE_ACCOUNT??"{}") as {project_id:string;client_email:string;private_key:string};
 if(!sa.project_id||!sa.client_email||!sa.private_key)throw new Error("FCM_NOT_CONFIGURED");
 const now=Math.floor(Date.now()/1000);
 const segment=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
 const content=segment({alg:"RS256",typ:"JWT"})+"."+segment({iss:sa.client_email,scope:"https://www.googleapis.com/auth/firebase.messaging",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600});
 const sign=createSign("RSA-SHA256");sign.update(content);const assertion=content+"."+sign.sign(sa.private_key,"base64url");
 const response=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error("FCM_AUTH_UNAVAILABLE");
 const data=await response.json() as {access_token:string};
 return {project:sa.project_id,token:data.access_token};
}
export async function sendUpdatePush(transport:string,address:string,messageId:string,locale="en") {
 const language=locale.toLowerCase().split("-")[0];
 const body=language==="ja"?"新しいアップデートがあります。":language==="zh"?"你有一条新动态。":"You have a useful update.";
 const payload={title:"Albarque",body,locale:language==="ja"?"ja":language==="zh"?"zh-CN":"en",messageId,url:"/updates?message="+encodeURIComponent(messageId)};
 if(transport==="desktop") {
  const notify=desktopNotifier();
  if(!notify)throw new Error("DESKTOP_NOTIFICATIONS_UNAVAILABLE");
  notify({title:payload.title,body:payload.body,url:payload.url});
  return {expired:false};
 }
 if(transport==="webpush") {
  const s=JSON.parse(address) as webpush.PushSubscription;
  if(!validWebSubscription(s))return {expired:true};
  try {
   await webpush.sendNotification(s,JSON.stringify(payload),{TTL:3600,timeout:10000,vapidDetails:{subject:process.env.ALBARQUE_VAPID_SUBJECT!,publicKey:process.env.ALBARQUE_VAPID_PUBLIC_KEY!,privateKey:process.env.ALBARQUE_VAPID_PRIVATE_KEY!}});
   return {expired:false};
  }catch(error){const status=(error as {statusCode?:number}).statusCode;if(status===404||status===410)return {expired:true};throw new Error("WEB_PUSH_UNAVAILABLE");}
 }
 const auth=await fcmAccessToken();
 const response=await fetch("https://fcm.googleapis.com/v1/projects/"+encodeURIComponent(auth.project)+"/messages:send",{
  method:"POST",headers:{authorization:"Bearer "+auth.token,"content-type":"application/json"},
  body:JSON.stringify({message:{token:address,data:payload,android:{priority:"high",ttl:"3600s",collapse_key:messageId}}}),signal:AbortSignal.timeout(10000)});
 if(!response.ok){
  const error=await response.json().catch(()=>({})) as {error?:{details?:Array<{errorCode?:string}>}};
  if(error.error?.details?.some(d=>d.errorCode==="UNREGISTERED"))return {expired:true};
  throw new Error("FCM_DELIVERY_UNAVAILABLE");
 }
 return {expired:false};
}
export async function processUpdateNotifications(db:DB=createSupabaseAdmin(),parallel=false) {
 if(updatesMode()!=="on")return {processed:0};
 const jobs=await updateData((parallel?db.rpc("om_claim_due_update_notifications",{p_limit:24}):db.rpc("om_claim_update_notifications"))) as unknown as Array<{id:string;user_id:string;device_id:string;message_id:string;urgent:boolean;attempts:number;lease_token:string}>??[];
 async function deliver(j:typeof jobs[number]) {
  const patch=(values:Record<string,unknown>)=>updateData(db.from("manager_update_notifications").update(values).eq("id",j.id).eq("lease_token",j.lease_token).eq("status","running"));
  try {
   const settings=await connectedSettings(j.user_id,db),p=settings.connected_preferences;
   const device=await updateData<{transport:"webpush"|"fcm"|"desktop";encrypted_address:string}>(db.from("manager_update_devices").select("*").eq("user_id",j.user_id).eq("id",j.device_id).eq("active",true).maybeSingle());
   const finding=await updateData<{dismissed_at:string|null;assessment?:{emailEvidence?:EmailEvidencePacket;scheduleRisk?:boolean;scheduleRisks?:Array<{second:{endsAt:string}}>};sources:Array<{type:string;id:string;version:string}>}>(db.from("manager_update_findings").select("dismissed_at,sources,assessment").eq("user_id",j.user_id).eq("delivered_message_id",j.message_id).maybeSingle());
   if(settings.paused||!device||!finding||finding.dismissed_at||p.notifications==="off"||(p.notifications==="urgent"&&!j.urgent)){
    await patch({status:"canceled",lease_token:null,lease_expires_at:null});return;
   }
   let current=!expiredScheduleFinding(finding.assessment);
   if(finding.assessment?.emailEvidence&&!await evidencePacketCurrent(j.user_id,finding.assessment.emailEvidence,true,db))current=false;
   for(const source of finding.sources){
    if(!p.sources.includes(source.type as typeof p.sources[number])){current=false;break;}
    const fresh=await updateData<{version:string;document?:{subject?:string;text_body?:string;sender?:string}}>(db.rpc("om_connected_update_source",{p_user:j.user_id,p_type:source.type,p_id:source.id,p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"}));
    if(!fresh||fresh.version!==source.version||(source.type==="email"&&updatesEmailExclusion(fresh.document?.subject??"",fresh.document?.text_body??"",fresh.document?.sender))){current=false;break;}
   }
   if(!current){await patch({status:"canceled",lease_token:null,lease_expires_at:null});return;}
   const due=quietUntil(p,settings.time_zone,j.urgent),now=Date.now();
   if(due.getTime()>now+1000){await patch({status:"pending",attempts:Math.max(0,j.attempts-1),run_after:due.toISOString(),lease_token:null,lease_expires_at:null});return;}
   const readiness=pushReadiness();
   if(!readiness[device.transport as "webpush"|"fcm"|"desktop"]){await patch({status:"pending",attempts:Math.max(0,j.attempts-1),run_after:new Date(now+15*60000).toISOString(),lease_token:null,lease_expires_at:null,last_error:"transport_not_configured"});return;}
   // A slow earlier delivery must not let an expired/reclaimed worker send this job.
   const renewed=await updateData<{id:string}>(db.from("manager_update_notifications").update({lease_expires_at:new Date(Date.now()+60000).toISOString()}).eq("id",j.id).eq("lease_token",j.lease_token).eq("status","running").gt("lease_expires_at",new Date().toISOString()).select("id").maybeSingle());
   if(!renewed)return;
   const result=await sendUpdatePush(String(device.transport),device.transport==="desktop"?"":decryptSecret(String(device.encrypted_address)),j.message_id,updatesOutputLanguage(p,settings.locale));
   if(result.expired)await updateData(db.from("manager_update_devices").update({active:false}).eq("id",j.device_id).eq("user_id",j.user_id));
   await patch({status:result.expired?"canceled":"sent",lease_token:null,lease_expires_at:null,last_error:null});
  }catch{
   await patch({status:j.attempts>=5?"failed":"pending",run_after:new Date(Date.now()+2**j.attempts*60000).toISOString(),lease_token:null,lease_expires_at:null,last_error:"delivery_unavailable"});
  }
 }
 if(parallel){
  const outcomes=await Promise.allSettled(jobs.map(deliver));
  return {processed:jobs.length,settlementFailures:outcomes.filter(r=>r.status==="rejected").length};
 }
 for(const j of jobs)await deliver(j);
 return {processed:jobs.length};
}
