import type { ConnectedAssessmentLease } from "./connected-assessment-lease";
import { calendarBlocksTime } from "@/lib/calendar-time-meaning";
import { calendarUpdateWording } from "./calendar-update-wording";
import { compareCalendarEvents, occurrenceFromDocument, estimatedCalendarEnd } from "@/lib/calendar-consistency";
import { loadCalendarScheme } from "./calendar-scheme-store";
import {resolveManagerVoice} from "@/lib/manager-voice";
import type {AgentVoicePreset} from "@/lib/types";
import {createHash} from "node:crypto";
import {emailScheduleEvent,inviteScheduleEvent,schedulePairs,scheduleRisk,scheduleRiskStillSupported,type ScheduleEvent,type ScheduleInvite,type ScheduleRisk} from "@/lib/updates-schedule";
import {updatesEmailExclusion} from "@/lib/updates-promotions";
import {updatesMode,type UpdateEvidenceSource,type UpdateFinding} from "@/lib/updates-policy";
import {createSupabaseAdmin} from "./supabase-admin";
import {connectedSettings,documentSource,getConnectedUpdateSource,updateData,type ConnectedSettings} from "./connected-update-source";
import {canRunAiJob} from "./ai-capabilities";
import {boundEmailEvidence,evidencePacketCurrent,type EmailEvidencePacket,type EvidenceSource,type EmailThreadState} from "./email-evidence";
import {updateRouteEstimate} from "./updates-routes";
type DB=ReturnType<typeof createSupabaseAdmin>;
type Source=NonNullable<Awaited<ReturnType<typeof getConnectedUpdateSource>>>;
type StoredRisk={situationKey?:string;scheduleRisk:true;scheduleKey:string;scheduleFingerprint:string;scheduleRisks:ScheduleRisk[];scheduleSources:UpdateEvidenceSource[];emailEvidence?:EmailEvidencePacket};
type Active={id:string;assessment:StoredRisk;sources:UpdateEvidenceSource[];dismissed_at?:string;dismissal_reason?:string};
const key=(e:Pick<ScheduleEvent,"type"|"id">)=>e.type+":"+e.id;
function calendarEvent(source:Source):ScheduleEvent|undefined{
 const d=source.document;
 if(!calendarBlocksTime({title:String(d.title??""),startsAt:String(d.starts_at??""),endsAt:String(d.ends_at??""),allDay:Boolean(d.all_day),kind:String(d.kind??"")})||d.all_day||d.status==="cancelled"||d.transparency==="transparent"||d.response_status==="declined")return;
 return {type:"calendar",id:source.id,version:source.version,title:String(d.title??"Calendar event"),startsAt:String(d.starts_at??""),endsAt:String(d.ends_at??""),location:String(d.location??""),estimatedEnd:estimatedCalendarEnd(String(d.notes??d.description??"")),tentative:d.status==="tentative"||d.response_status==="tentative"||d.response_status==="needsAction"};
}
function emailEvent(source:Source,zone:string,now:Date){
 const d=source.document;
 if(d.direction==="outgoing"||updatesEmailExclusion(String(d.subject??""),String(d.text_body??""),String(d.sender??"")))return;
 return emailScheduleEvent({id:source.id,version:source.version,title:String(d.subject??"Invitation"),body:String(d.text_body??""),receivedAt:String(d.received_at??"")},zone,now);
}
/**
 * Schedule events for messages that carry a parsed invite (step 7c). A message in the map is
 * read from its invite only; undefined means its invite is not a schedulable interval. Messages
 * without an invite, or when invites cannot be read, are left to the text rules.
 */
export async function emailInviteScheduleEvents(db:Pick<DB,"from">,userId:string,ids:string[],versions:Map<string,string>=new Map()){
 const events=new Map<string,ScheduleEvent|undefined>();
 if(!ids.length)return events;
 let rows:Array<ScheduleInvite&{user_id:string;message_id:string}>;
 try{
  rows=await updateData<typeof rows>(db.from("email_calendar_invites")
   .select("user_id,message_id,method,status,summary,starts_at,ends_at,all_day,rrule,location,partstat,recurrence_id")
   .eq("user_id",userId).in("message_id",ids).in("method",["REQUEST","CANCEL"]).order("starts_at"))??[];
 }catch{
  // The invite is an enhancement: without it the text rules decide, as before step 7c.
  return events;
 }
 for(const row of rows){
  if(row.user_id!==userId)continue;
  // A message with several invites (or a series plus a changed occurrence) is not one interval.
  if(events.has(row.message_id)){events.set(row.message_id,undefined);continue;}
  events.set(row.message_id,row.recurrence_id?undefined:inviteScheduleEvent({id:row.message_id,version:versions.get(row.message_id)??"",invite:row}));
 }
 return events;
}
async function requireScheduleAutomation(userId:string,db:DB){
 const workflow=await updateData<{paused_at:string|null}>(db.from("llm_automatic_workflows").select("paused_at").eq("user_id",userId).eq("workflow","chat:email_summary").maybeSingle());
 if(workflow?.paused_at)throw new Error("LLM_BLOCKED: automatic_paused");
}
export async function scanScheduleUpdates(s:ConnectedSettings,db:DB,now=new Date(),trigger?:{type:"calendar"|"email";id:string}){
 const active=await updateData<Active[]>(db.from("manager_update_findings").select("id,assessment,sources").eq("user_id",s.user_id).is("dismissed_at",null).eq("shadow",updatesMode()!=="on").contains("assessment",{scheduleRisk:true}).limit(100))??[];
 if(!s.connected_preferences.sources.includes("calendar")){
  for(const f of active)await updateData(db.from("manager_update_findings").update({dismissed_at:now.toISOString(),dismissal_reason:"stale"}).eq("user_id",s.user_id).eq("id",f.id).is("dismissed_at",null));return;
 }
 await requireScheduleAutomation(s.user_id,db);
 const sources=new Map<string,Source>(),events=new Map<string,ScheduleEvent>(),packets=new Map<string,EmailEvidencePacket>();
 const add=async(type:"calendar"|"email",id:string)=>{
  const k=key({type,id});if(sources.has(k))return;
  const source=await getConnectedUpdateSource(s.user_id,type,id,db);if(!source)return;
  if(type==="email"){
   const snapshot=await updateData<{states:EmailThreadState[];sources:EvidenceSource[]}>(db.rpc("om_updates_email_thread_state",{p_user:s.user_id,p_ids:[id],p_automatic:true,p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"}));
   if(!snapshot?.states.some(state=>state.incoming?.id===id))return;
   const sent=snapshot.sources.filter(row=>row.direction==="outgoing");
   if(sent.some(row=>/cancelled|canceled|cannot attend|can.t attend|decline|キャンセル|参加でき|不参加|无法参加|取消/i.test(row.text_body)))return;
   packets.set(k,boundEmailEvidence(snapshot.sources,id,1,{threadStates:snapshot.states,pinnedIds:snapshot.sources.map(row=>row.id),contextComplete:true}));
  }
  sources.set(k,source);
  const invite=type==="email"?await emailInviteScheduleEvents(db,s.user_id,[id],new Map([[id,source.version]])):undefined;
  const event=type==="calendar"?calendarEvent(source):invite?.has(id)?invite.get(id):emailEvent(source,s.time_zone,now);
  if(event)events.set(k,event);
 };
 if(trigger&&s.connected_preferences.sources.includes(trigger.type))await add(trigger.type,trigger.id);
 // Keep currently warned-about sources in the bounded window even if older mail is displaced.
 for(const finding of active)for(const ref of finding.sources)if((ref.type==="calendar"||ref.type==="email")&&s.connected_preferences.sources.includes(ref.type))await add(ref.type,ref.id);
 const local=await updateData(db.from("workspace_calendar_items").select("id").eq("user_id",s.user_id).gt("ends_at",now.toISOString()).lte("starts_at",new Date(now.getTime()+45*86400000).toISOString()).eq("all_day",false).order("starts_at").limit(100))??[];
 for(const row of local)await add("calendar",String(row.id));
 const cached=await updateData(db.from("manager_update_calendar_cache").select("id").eq("user_id",s.user_id).eq("active",true).like("id","google:%").limit(150))??[];
 for(const row of cached)await add("calendar",String(row.id));
 if(s.connected_preferences.sources.includes("email")){
  const mails=await updateData(db.from("email_messages").select("id,subject,text_body,received_at").eq("user_id",s.user_id).eq("direction","incoming").gte("received_at",new Date(now.getTime()-90*86400000).toISOString()).order("received_at",{ascending:false}).limit(250))??[];
  let count=0;
  const invites=await emailInviteScheduleEvents(db,s.user_id,mails.map(row=>String(row.id)));
  for(const row of mails){
   if(count>=20)break;
   if(invites.has(String(row.id))){if(!invites.get(String(row.id)))continue;}
   else if(!emailScheduleEvent({id:String(row.id),version:"",title:String(row.subject??""),body:String(row.text_body??""),receivedAt:String(row.received_at??"")},s.time_zone,now))continue;
   await add("email",String(row.id));count++;
  }
 }
 // Exact source links identify an email already represented by a calendar item.
 for(const source of sources.values())if(source.type==="calendar"){
  if(source.document.source_id)events.delete("email:"+String(source.document.source_id));
  if(!source.id.startsWith("google:")&&source.document.external_event_id)events.delete("calendar:google:"+String(source.document.external_event_id));
 }
 const duplicates = compareCalendarEvents([...sources.values()].filter(source=>source.type==="calendar").map(source=>occurrenceFromDocument(source.id,source.version,source.document)),s.time_zone,await loadCalendarScheme(s.user_id));
 for(const comparison of duplicates)for(const event of comparison.events)if(event.id!==comparison.retainedId)events.delete("calendar:"+event.id);
 const groups=new Map<string,ScheduleRisk[]>(),budget={remaining:4},checkedJourneys=new Set<string>();
 const journey=(first:ScheduleEvent,second:ScheduleEvent)=>key(first)+"|"+key(second);
 for(const pair of schedulePairs([...events.values()],now,45)){
  // An optional invitation does not establish travel or an obligation to attend.
  const route=pair.gap>=0&&!pair.first.tentative&&!pair.second.tentative&&!pair.first.estimatedEnd&&!pair.second.estimatedEnd&&!pair.first.dateInferred&&!pair.second.dateInferred?await updateRouteEstimate(s.user_id,pair.first,pair.second,db,budget,now):undefined;
  if(route&&Number.isFinite(route.minutes)&&route.minutes>0)checkedJourneys.add(journey(pair.first,pair.second));
  const risk=scheduleRisk(pair.first,pair.second,pair.gap,route);if(!risk)continue;
  if(Date.parse(pair.first.startsAt)>now.getTime()+14*86400000&&risk.kind!=="travel"&&risk.kind!=="overlap")continue;
  const anchor=[key(pair.first),key(pair.second)].sort()[0],group=groups.get(anchor)??[];
  if(group.length<3)group.push(risk);groups.set(anchor,group);
 }
 const prepared=new Set<string>();
 for(const [anchor,risks] of [...groups].slice(0,30)){
  const refs=[...new Set(risks.flatMap(r=>[key(r.first),key(r.second)]))].sort();
  const anchorEvent=events.get(anchor)!;
  const emailPackets=refs.flatMap(ref=>packets.has(ref)?[packets.get(ref)!]:[]);
  const emailEvidence=emailPackets.length?boundEmailEvidence(emailPackets.flatMap(p=>p.sources),emailPackets[0].sources[0]?.id,1,{threadStates:emailPackets.flatMap(p=>p.threadStates??[]).filter((state,index,all)=>all.findIndex(x=>x.accountKey===state.accountKey&&x.threadKey===state.threadKey)===index),pinnedIds:emailPackets.flatMap(p=>p.sources.map(row=>row.id)),contextComplete:true}):undefined;
  const fingerprint=createHash("sha256").update(JSON.stringify([s.time_zone,s.locale,s.connected_preferences.languageMode,s.connected_preferences.language,emailEvidence?.fingerprint,refs.map(ref=>[ref,sources.get(ref)!.version]),risks.map(r=>[r.kind,key(r.first),key(r.second),r.minutes,r.route?.minutes,r.route?.mode])])).digest("hex");
  const previous=active.find(f=>f.assessment.scheduleKey===anchor);
  prepared.add(anchor);
  if(previous?.assessment.scheduleFingerprint===fingerprint)continue;
  const assessment:StoredRisk={situationKey:"schedule:"+risks.flatMap(r=>[key(r.first),key(r.second)]).sort().join("|"),scheduleRisk:true,scheduleKey:anchor,scheduleFingerprint:fingerprint,scheduleRisks:risks,scheduleSources:refs.map(ref=>documentSource(sources.get(ref)!)),...(emailEvidence?{emailEvidence}:{})};
  // Include a resolved generation so a genuinely recurring risk can return after resolution.
  const resolved=await updateData<Array<{id:string;assessment:StoredRisk}>>(db.from("manager_update_findings").select("id,assessment").eq("user_id",s.user_id).not("dismissed_at","is",null).eq("shadow",updatesMode()!=="on").contains("assessment",{scheduleRisk:true,scheduleKey:anchor}).order("dismissed_at",{ascending:false}).limit(1))??[];
  await updateData(db.from("manager_update_candidates").upsert({user_id:s.user_id,source_type:anchorEvent.type,source_id:anchorEvent.id,version:anchorEvent.version,temporal_key:"schedule:v1:"+fingerprint+":"+(resolved[0]?.id??""),priority:80,assessment},{onConflict:"user_id,source_type,source_id,version,temporal_key",ignoreDuplicates:true}));
 }
 for(const finding of active){
  if(prepared.has(finding.assessment.scheduleKey)||groups.has(finding.assessment.scheduleKey))continue;
  const refs=finding.sources,changed=refs.some(ref=>sources.get(key({type:ref.type as "calendar"|"email",id:ref.id}))?.version!==ref.version);
  // Provider outage/estimate expiry is not evidence that an unchanged travel risk was fixed.
  if(!changed&&finding.assessment.scheduleRisks.every(r=>r.kind==="travel"&&scheduleRiskStillSupported(r)&&!checkedJourneys.has(journey(r.first,r.second))&&Date.parse(r.second.endsAt)>now.getTime()&&events.has(key(r.first))&&events.has(key(r.second))))continue;
  await updateData(db.from("manager_update_findings").update({dismissed_at:now.toISOString(),dismissal_reason:changed?"stale":"resolved"}).eq("user_id",s.user_id).eq("id",finding.id).is("dismissed_at",null));
 }
}
const scheduleNextSteps: Record<"en" | "ja" | "zh-CN", Record<AgentVoicePreset, string>> = {
  "en": {
    strict_professional: "Confirm attendance and the required buffer. Adjust either event if necessary.",
    warm_friend: "Take a moment to check which events you’ll attend and how much time you need between them. You can adjust either event if it helps.",
    creative_partner: "Will you attend both, and how much time do you need between them? That will help you decide whether to move either event.",
    sharp_manager: "Check which events you’ll attend and how much time you need. Move an event if you need more time.",
    calm_operator: "Check attendance and the buffer you need, then decide whether to adjust either commitment.",
  },
  "zh-CN": {
    strict_professional: "请确认出席安排和所需的间隔时间，并视需要调整其中一项日程。",
    warm_friend: "可以先看看哪些活动会参加、两场之间需要留多久，再按自己的安排决定要不要调整。",
    creative_partner: "两项活动都会参加吗？中间需要留多久？可以据此判断是否要调整其中一项。",
    sharp_manager: "先确认会参加哪些活动、需要留多久。时间不够就调整其中一项。",
    calm_operator: "请核对是否参加以及所需缓冲；如有必要，再决定是否调整安排。",
  },
  "ja": {
    strict_professional: "出席の有無と必要な間隔をご確認のうえ、必要に応じてどちらかの予定をご調整ください。",
    warm_friend: "どちらに出席するか、間にどれくらい時間があると安心か、確認してみてください。必要なら片方の予定を調整できます。",
    creative_partner: "両方に出席しますか？ 間にどれくらい時間が必要か考えると、どちらかを調整するか判断しやすくなります。",
    sharp_manager: "出席する予定と必要な間隔を確認してください。時間が足りなければ、どちらかを調整してください。",
    calm_operator: "出席するかどうかと、予定の間に必要な時間を確認し、必要に応じて調整してください。",
  },
};

function riskFinding(stored:StoredRisk,s:ConnectedSettings,voicePreset:unknown):UpdateFinding{
 const language=(s.connected_preferences.languageMode==="designated"?s.connected_preferences.language:s.locale).toLowerCase().split("-")[0];
 const zh=language==="zh",ja=language==="ja";
 const fmt=(at:string)=>new Intl.DateTimeFormat(ja?"ja-JP":zh?"zh-CN":"en-GB",{timeZone:s.time_zone,month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23",year:"numeric"}).format(new Date(at));
 const label=(e:ScheduleEvent)=>e.title.replace(/https?:\/\/\S+|[<>]/g,"").slice(0,100)+(e.tentative?(ja?"（仮予定・招待）":zh?"（暂定／邀请）":" (tentative/invitation)"):"")+(e.dateInferred?(ja?"（年はメールの日付から推定）":zh?"（年份依据邮件日期推定）":" (year inferred from message date)"):"");
 const summary=stored.scheduleRisks.map(r=>{
  const names=label(r.first)+" ["+fmt(r.first.startsAt)+"–"+fmt(r.first.endsAt)+"] / "+label(r.second)+" ["+fmt(r.second.startsAt)+"–"+fmt(r.second.endsAt)+"]";
  if(r.kind==="overlap")return ja?`${names}：予定が${r.minutes}分重なっています。`:zh?names+"：时间重叠 "+r.minutes+" 分钟。":names+": overlaps by "+r.minutes+" minutes.";
  if(r.kind==="travel_check")return names+": "+r.minutes+" minutes between "+r.first.location+" and "+r.second.location+". Transport has not been checked; offer to compare options.";
  if(r.kind==="travel")return ja?`${names}：予定の間隔は${r.minutes}分です。Google Routes による移動時間の目安は${r.route!.minutes}分です（所要時間は変わる場合があります）。`:zh?names+"：间隔 "+r.minutes+" 分钟；Google Routes 的 "+r.route!.mode+" 路程估计需 "+r.route!.minutes+" 分钟（估计可能变化）。":names+": "+r.minutes+" minutes available; Google Routes estimates "+r.route!.minutes+" minutes by "+r.route!.mode+" from "+r.first.location+" to "+r.second.location+" (estimate may change).";
  return ja?`${names}：予定の間に${r.minutes}分しかありません。`:zh?names+"：只有 "+r.minutes+" 分钟缓冲。":names+": only "+r.minutes+" minutes of buffer.";
 }).join("\n\n").slice(0,1000);
 return {decision:"surface",reason:"schedule_risk",summary,significance:ja?"両方の予定に対応するのは難しいかもしれません。招待を受けただけでは、出席が確定したわけではありません。":zh?"这些安排可能无法兼顾；邀请不代表已经承诺参加。":"These commitments may be difficult to combine. An invitation does not establish a commitment to attend.",nextStep:scheduleNextSteps[ja?"ja":zh?"zh-CN":"en"][resolveManagerVoice(voicePreset)],urgent:false,confidence:1};
}
export async function finishScheduleCandidate(c:{id:string;user_id:string;lease_token:string;created_at:string;assessment?:unknown},db:DB,lease?:ConnectedAssessmentLease){
 const stored=c.assessment as StoredRisk,s=await connectedSettings(c.user_id,db);
 if(!stored?.scheduleRisk||!stored.scheduleRisks?.length||s.paused||!s.connected_preferences.sources.includes("calendar")||!await canRunAiJob(c.user_id,c.created_at,db))return;
 const skip=async (reason:string)=>{
  if(lease){
   if(!await lease.settle("succeeded",reason))throw new Error("UPDATES_ASSESSMENT_LEASE_LOST");
  } else await updateData(db.from("manager_update_candidates").update({status:"succeeded",last_error:reason,lease_token:null,lease_expires_at:null}).eq("id",c.id).eq("user_id",c.user_id).eq("lease_token",c.lease_token));
 };
 await requireScheduleAutomation(c.user_id,db);
 if(!stored.scheduleRisks.every(scheduleRiskStillSupported)){
  await skip("schedule_policy_changed");return;
 }
 for(const ref of stored.scheduleSources){
  const current=await getConnectedUpdateSource(c.user_id,ref.type,ref.id,db);
  if(!s.connected_preferences.sources.includes(ref.type)||!current||current.version!==ref.version){
   await skip("source_changed");return;
  }
 }
 if(stored.emailEvidence&&!await evidencePacketCurrent(c.user_id,stored.emailEvidence,true,db))throw new Error("UPDATES_EVIDENCE_CHANGED");
 if(stored.scheduleRisks.some(r=>Date.parse(r.second.endsAt)<=Date.now())){
  await skip("schedule_expired");return;
 }
 const settings=await updateData<{bootstrap_answers?:{voicePreset?:unknown}}>(db.from("workspace_settings").select("bootstrap_answers").eq("user_id",c.user_id).maybeSingle());
 const current = async () => {
  const latest = await connectedSettings(c.user_id,db);
  if(latest.paused || !latest.connected_preferences.sources.includes("calendar") || !await canRunAiJob(c.user_id,c.created_at,db))throw new Error("UPDATES_EVIDENCE_CHANGED");
  for(const ref of stored.scheduleSources){const fresh=await getConnectedUpdateSource(c.user_id,ref.type,ref.id,db);if(!fresh||fresh.version!==ref.version)throw new Error("UPDATES_EVIDENCE_CHANGED");}
  if(stored.emailEvidence&&!await evidencePacketCurrent(c.user_id,stored.emailEvidence,true,db))throw new Error("UPDATES_EVIDENCE_CHANGED");
 };
 const wording = await calendarUpdateWording(c.user_id,c.id,s,{risks:stored.scheduleRisks,baseline:riskFinding(stored,s,settings?.bootstrap_answers?.voicePreset)},current,lease);
 const assessment={...stored,...riskFinding(stored,s,settings?.bootstrap_answers?.voicePreset),...wording,
  urgent:stored.scheduleRisks.some(r=>Date.parse(r.second.startsAt)>Date.now()&&Date.parse(r.second.startsAt)<=Date.now()+86400000),
  importance:{category:"commitment",consequence:wording.significance,evidence:wording.summary,situationKey:stored.situationKey,changeKey:stored.scheduleFingerprint}};
 lease?.signal.throwIfAborted();
 await updateData(db.rpc("om_finish_connected_update",{p_id:c.id,p_token:c.lease_token,p_assessment:assessment,p_sources:stored.scheduleSources,p_shadow:updatesMode()!=="on",p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"}));
}
