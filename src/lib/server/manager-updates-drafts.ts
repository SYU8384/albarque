import { evidencePacketCurrent,type EmailEvidencePacket } from "./email-evidence";
import { compactSentReviewEvidence } from "@/lib/sent-review-policy";
import { loadReviewAttachments } from "./sent-review-attachments";
import { createSupabaseAdmin } from "./supabase-admin";
import { getReplyDraftForMessage, generateDraftForEmailMessage } from "./email-drafts";
import { proactiveReplyFreshness } from "./manager-updates-actions";
import { processJobQueue } from "./job-queue";
import type { ProactiveDraftJob, ProactiveDraftResult } from "@/lib/proactive-draft-jobs";
import { requireAiAccess, canRunAiJob, aiTemporarilyUnavailable } from "./ai-capabilities";
type DB = ReturnType<typeof createSupabaseAdmin>;
type Row = { email_messages?:{subject:string};id:string;user_id:string;event_id:string;message_id:string;status:ProactiveDraftJob["status"];draft_id:string|null;error:string|null;created_at:string;updated_at:string;lease_token:string;lease_expires_at:string;source_version:string };
async function checked<T>(query:PromiseLike<{data:T|null;error:{message:string}|null}>) {const {data,error}=await query;if(error)throw new Error(error.message);return data;}
function view(row:Row):ProactiveDraftJob {return {subject:row.email_messages?.subject,id:row.id,eventId:row.event_id,messageId:row.message_id,status:row.status,draftId:row.draft_id??undefined,error:row.error??undefined,createdAt:row.created_at,updatedAt:row.updated_at};}
export async function enqueueProactiveDraft(userId:string,eventId:string,db:DB=createSupabaseAdmin()):Promise<ProactiveDraftResult> {
 const event=await checked<{message_id:string}>(db.from("manager_proactive_events").select("message_id").eq("user_id",userId).eq("id",eventId).not("delivered_message_id","is",null).maybeSingle());
 if(!event)throw new Error("Highlight not found.");
 const existing=await getReplyDraftForMessage(userId,event.message_id);
 if(existing)return {draftId:existing.id};
 await requireAiAccess(userId, db);
 const rows=await checked<Row[]>(db.rpc("om_enqueue_proactive_draft",{p_user_id:userId,p_event_id:eventId}));
 if(!rows?.[0])throw new Error("Could not queue the draft.");
 // Explicit Make draft has the same redraft semantics as Inbox. Queue admission
 // verifies owner and current evidence before revoking an earlier dismissal.
 await checked(db.rpc("om_approval_allow_reply",{p_user_id:userId,p_message_id:event.message_id}));
 return {job:view(rows[0])};
}
export async function listProactiveDraftJobs(userId:string,eventId?:string,db:DB=createSupabaseAdmin()):Promise<ProactiveDraftJob[]> {
 let query=db.from("manager_proactive_draft_jobs").select("*,email_messages(subject)").eq("user_id",userId).order("created_at",{ascending:false}).limit(100);
 if(eventId)query=query.eq("event_id",eventId);
 else query=query.gte("created_at",new Date(Date.now()-86400000).toISOString());
 const rows=await checked<Row[]>(query);
 const latest=new Map<string,Row>();for(const row of rows??[])if(!latest.has(row.message_id))latest.set(row.message_id,row);
 return [...latest.values()].map(row=>row.status==="running"&&Date.parse(row.lease_expires_at)<=Date.now()?view({...row,status:"failed",error:"interrupted"}):view(row));
}
export async function processProactiveDraftJobs(jobId?:string,db:DB=createSupabaseAdmin()) {
 // Scheduled drafts wait out a provider pause; a draft someone just asked for answers now.
 if(!jobId&&await aiTemporarilyUnavailable())return [];
 return processJobQueue<Row>({name:"updates-drafts",batchSize:{max:1},
 claim:async()=>await checked<Row[]>(db.rpc("om_claim_proactive_draft",{p_job_id:jobId??null}))??[],
 process:async job=>{
  if (!await canRunAiJob(job.user_id, job.created_at, db)) {
    await checked(db.rpc("om_finish_proactive_draft",{p_user_id:job.user_id,p_job_id:job.id,p_token:job.lease_token,p_error:"AI assistance is unavailable. Create a reply manually."}));
    return;
  }
  const start=Date.now();
  const event=await checked<{assessment:unknown;evidence_packet?:unknown}>(db.from("manager_proactive_events").select("assessment,evidence_packet").eq("user_id",job.user_id).eq("id",job.event_id).maybeSingle());
  const existing=await getReplyDraftForMessage(job.user_id,job.message_id);
  if(existing){await checked(db.rpc("om_finish_proactive_draft",{p_user_id:job.user_id,p_job_id:job.id,p_token:job.lease_token,p_existing_draft_id:existing.id}));return;}
  if((await proactiveReplyFreshness(job.user_id,job.event_id,db)).sourceChanged)throw new Error("source_changed");
  const packet=event?.evidence_packet as EmailEvidencePacket|undefined;
  if(packet&&!await evidencePacketCurrent(job.user_id,packet,false,db))throw new Error("source_changed");
  const assessment=event?.assessment as {postSendReview?:boolean;attachmentEvidence?:Array<{attachmentId:string;sha256:string}>}|undefined;
  if(assessment?.postSendReview){
    const files=await loadReviewAttachments(job.user_id,job.message_id,db);
    if(assessment.attachmentEvidence?.some(e=>!files.some(f=>f.attachmentId===e.attachmentId&&f.sha256===e.sha256)))throw new Error("SENT_REVIEW_ATTACHMENT_CHANGED");
  }
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {await Promise.race([generateDraftForEmailMessage(job.user_id,job.message_id,{
   beforePersist:async()=>{if(packet&&!await evidencePacketCurrent(job.user_id,packet,false,db))throw new Error("source_changed");},
   instructions:"Draft only from supported facts. If a decision, agreed hours, dates, or commitment is missing, use a clear placeholder for the user to complete. Never invent agreement or imply a decision has been made. If this is a post-send review, draft a corrective follow-up to the original recipients addressing only the supported issue; express uncertainty as a request for confirmation. Evidence: " + (assessment?.postSendReview ? compactSentReviewEvidence(event?.assessment) : JSON.stringify({assessment:event?.assessment,evidence:packet?.sources,coverage:packet?.coverage})),
   backgroundJob:{id:job.id,token:job.lease_token,deadline:Date.parse(job.lease_expires_at)},
  }),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Draft preparation expired. Retry.")),Math.max(1,Date.parse(job.lease_expires_at)-Date.now()));})]);}finally{clearTimeout(timer);}
  console.info("[updates-drafts] completed",{jobId:job.id,queueWaitMs:start-Date.parse(job.created_at),executionMs:Date.now()-start});
 },complete:async()=>{},classifyError:message=>({kind:"terminal",message}),
 fail:async(job,error)=>{await checked(db.rpc("om_finish_proactive_draft",{p_user_id:job.user_id,p_job_id:job.id,p_token:job.lease_token,p_error:error.message==="source_changed"?"source_changed":"Could not prepare this draft. Retry when Alba is available."})).catch(async()=>{await checked(db.from("manager_proactive_draft_jobs").update({status:"failed",error:"interrupted",finished_at:new Date().toISOString(),lease_token:null,lease_expires_at:null}).eq("user_id",job.user_id).eq("id",job.id).eq("status","running").eq("lease_token",job.lease_token));});},
 },1);
}
