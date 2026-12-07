import type {SupabaseClient} from "@supabase/supabase-js";
import {createSupabaseAdmin} from "./supabase-admin";
import {proposalAdmissionComplete, type WorkspaceProposalBatchRow} from "./proposal-batch-row";
import {suggestionReviewGroups} from "./suggestion-identity";
import {proactiveActionKind} from "@/lib/proactive-actions";
import type {SharedUpdateAction} from "@/lib/shared-update-actions";
async function rows<T>(query:PromiseLike<{data:T[]|null;error:{message:string}|null}>):Promise<T[]> {
 const result=await query;if(result.error)throw new Error(result.error.message);return result.data??[];
}
type Batch=Pick<WorkspaceProposalBatchRow, "id" | "title" | "status" | "source_message_id" | "primary_item_kind" | "suggestion_admission_required">;
type Mutation={id:string;proposal_batch_id:string;kind:string;payload:Record<string,unknown>};
/** Read the existing proposal, dismissal and object records; viewing Updates never changes an action. */
export async function readSharedUpdateActions(userId:string,sourceIds:string[],db:SupabaseClient=createSupabaseAdmin()):Promise<SharedUpdateAction[]> {
 const sources=[...new Set(sourceIds)];if(!sources.length)return [];
 const [links,legacy]=await Promise.all([
  rows<{proposal_batch_id:string;email_message_id:string}>(db.from("workspace_proposal_sources").select("proposal_batch_id,email_message_id").eq("user_id",userId).in("email_message_id",sources)),
  rows<Batch>(db.from("workspace_proposal_batches").select("id,title,status,source_message_id,primary_item_kind,suggestion_admission_required").eq("user_id",userId).in("source_message_id",sources)),
 ]);
 const ids=[...new Set([...links.map(s=>s.proposal_batch_id),...legacy.map(b=>b.id)])];
 const actions:SharedUpdateAction[]=[];
 for(let at=0;at<ids.length;at+=40){
  const chunk=ids.slice(at,at+40);
  const [batches,pending,objects,dismissals,groups]=await Promise.all([
   rows<Batch>(db.from("workspace_proposal_batches").select("id,title,status,source_message_id,primary_item_kind,suggestion_admission_required").eq("user_id",userId).in("id",chunk).neq("status","superseded")),
   rows<Mutation>(db.from("pending_workspace_mutations").select("id,proposal_batch_id,kind,payload").eq("user_id",userId).in("proposal_batch_id",chunk)),
   rows<{proposal_batch_id:string;object_type:string;object_id:string}>(db.from("workspace_object_source_refs").select("proposal_batch_id,object_type,object_id").eq("user_id",userId).in("proposal_batch_id",chunk)),
   rows<{item_id:string;snapshot:{mutations?:Mutation[]}|null}>(db.from("approval_queue_state").select("item_id,snapshot").eq("user_id",userId).eq("kind","proposal").in("item_id",chunk)),
   suggestionReviewGroups(userId,chunk,db),
  ]);
  const calendarIds=objects.filter(o=>o.object_type==="calendar_item").map(o=>o.object_id);
  const calendar=calendarIds.length?await rows<{id:string;starts_at:string|null}>(db.from("workspace_calendar_items").select("id,starts_at").eq("user_id",userId).in("id",calendarIds)):[];
  for(const batch of batches){
   const sourceIds=[...new Set([batch.source_message_id,...links.filter(s=>s.proposal_batch_id===batch.id).map(s=>s.email_message_id)].filter((id):id is string=>!!id))];
   const base={proposalId:batch.id,title:batch.title,sourceIds};
   for(const mutation of pending.filter(m=>m.proposal_batch_id===batch.id && proposalAdmissionComplete(batch) && ["pending","partially_approved"].includes(batch.status))){
    const kind=proactiveActionKind(mutation.kind);if(!kind)continue;
    const calendar=(mutation.payload.calendarItem??mutation.payload.patch) as {startsAt?:string}|undefined;
    const group=groups.get(batch.id);
    actions.push({...base,proposalId:group?.leaderId??batch.id,id:group?`group:${group.id}:${kind}`:`proposal:${batch.id}:${mutation.id}`,mutationId:mutation.id,kind,state:"review",startsAt:calendar?.startsAt});
   }
   for(const object of objects.filter(o=>o.proposal_batch_id===batch.id)){
    const savedEvent=calendar.find(event=>event.id===object.object_id);
    if(object.object_type==="calendar_item"&&!savedEvent)continue;
    const kind=proactiveActionKind(object.object_type);if(kind)actions.push({...base,startsAt:savedEvent?.starts_at??undefined,id:`object:${batch.id}:${object.object_id}`,kind,state:"saved",object:{objectType:object.object_type,objectId:object.object_id}});
   }
   const dismissed=dismissals.find(d=>d.item_id===batch.id)?.snapshot?.mutations??[];
   for(const mutation of dismissed){
    const kind=proactiveActionKind(mutation.kind);if(!kind)continue;
    const calendar=(mutation.payload?.calendarItem??mutation.payload?.patch) as {startsAt?:string}|undefined;
    actions.push({...base,id:`proposal:${batch.id}:${mutation.id}`,mutationId:mutation.id,kind,state:"dismissed",startsAt:calendar?.startsAt});
   }
   if(batch.status==="rejected"&&!dismissed.length){
    const kind=proactiveActionKind(batch.primary_item_kind??"");
    if(kind)actions.push({...base,id:`dismissed:${batch.id}`,kind,state:"dismissed"});
   }
  }
 }
 const unique=new Map<string,SharedUpdateAction>();
 for(const action of actions){const previous=unique.get(action.id);unique.set(action.id,{...action,sourceIds:[...new Set([...(previous?.sourceIds??[]),...action.sourceIds])]});}
 return [...unique.values()];
}

export async function hiddenUpdateNews(userId:string,messageIds:string[],db:SupabaseClient=createSupabaseAdmin()) {
 if(!messageIds.length)return [];
 const messages=await rows<{id:string;metadata:Record<string,unknown>}>(db.from("manager_conversation_messages").select("id,metadata").eq("user_id",userId).in("id",messageIds));
 return messages.filter(message=>typeof message.metadata?.updateNewsDismissedAt==="string").map(message=>message.id);
}
/** Hide only this publication. Its proposals and later publications are untouched. */
export async function hideUpdateNews(userId:string,messageId:string,db:SupabaseClient=createSupabaseAdmin()) {
 const result=await db.from("manager_conversation_messages").select("id,metadata").eq("user_id",userId).eq("id",messageId).eq("role","assistant").maybeSingle();
 if(result.error)throw new Error(result.error.message);
 const row=result.data,metadata=row?.metadata as Record<string,unknown>|undefined;
 if(!row||!metadata||!(metadata.proactive||metadata.updateFinding||metadata.calendarGap))return false;
 const saved=await db.from("manager_conversation_messages").update({metadata:{...metadata,updateNewsDismissedAt:new Date().toISOString()}}).eq("user_id",userId).eq("id",messageId).filter("metadata","eq",JSON.stringify(metadata)).select("id");
 if(saved.error)throw new Error(saved.error.message);
 return Boolean(saved.data?.length);
}
