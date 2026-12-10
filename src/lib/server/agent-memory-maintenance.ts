import {createSupabaseAdmin} from "./supabase-admin";
import {refreshAgentMemoryIndex} from "./agent-memory";
import {memoryEmbeddingConfig} from "./memory-embeddings";
import {summaryUnits,groundedSelection,summarySelectionPrompt,type SummaryPlan} from "./agent-memory-summary";
import {callModel} from "./model-call";
import {runtimeUsage} from "./model-usage";
import {recordAgentUsageEvent} from "./agent-usage";
import {getAiCapabilities} from "./ai-capabilities";
type DB=ReturnType<typeof createSupabaseAdmin>;
async function fence(db:DB,userId:string,token:string,plan?:SummaryPlan){
 const lease=await db.rpc("om_fence_agent_memory_work",{p_user_id:userId,p_token:token});
 if(lease.error||lease.data!==true)throw new Error("MEMORY_LEASE_LOST");
 if(plan){
  const r=await db.from("manager_conversations").select("memory_revision").eq("user_id",userId).eq("id",plan.conversationId).is("archived_at",null).maybeSingle();
  if(r.error||!r.data||r.data.memory_revision!==plan.revision)throw new Error("MEMORY_SOURCE_CHANGED");
 }
}
async function summarize(userId:string,token:string,db:DB){
 const next=await db.rpc("om_agent_summary_plan",{p_user_id:userId});if(next.error)throw new Error("MEMORY_SUMMARY_UNAVAILABLE");
 if(!next.data)return false;
 const plan=next.data as unknown as SummaryPlan,units=summaryUnits(plan);
 let selected=groundedSelection(units),method="local-extractive";
 const key=[plan.conversationId,plan.revision,plan.level,plan.inputKey,"extractive-v1"].join(":");
 const allowance=await db.rpc("om_agent_memory_summary_allowance",{p_user_id:userId});
 if(!allowance.error&&allowance.data===true&&(await getAiCapabilities(userId)).available)try{
  const prompt=summarySelectionPrompt(units);
  const routed=await callModel({
   workflow:"manage_memory",userId,safeToRetry:false,maxInferenceAttempts:1,timeoutMs:60000,
   automaticInference:{source:"conversation-summary-v1",key},usageContext:{conversationId:plan.conversationId,summaryInputKey:plan.inputKey},
   taskAttribution:{taskKind:"memory_job",taskId:plan.conversationId},
   beforeInference:()=>fence(db,userId,token,plan),
   effort:"high",maxOutputTokens:4096,signal:AbortSignal.timeout(55000),
   messages:[{role:"user",content:prompt}],
   read:async(reply,session)=>{
    let choices:string[]|undefined;
    try{const value=JSON.parse(reply.text);if(Object.keys(value).length!==1||!Array.isArray(value.selected))throw new Error();groundedSelection(units,value.selected);choices=value.selected;}catch{/* Invalid selection is never accepted as source evidence. */}
    const valid=Boolean(choices)&&!reply.toolCalls.length&&reply.stopReason==="end";
    await recordAgentUsageEvent({userId,mode:"manage_memory",source:"chat",runtimeId:"native",contextIds:{contextKey:key},success:valid,...(!valid?{errorClass:"memory_summary_invalid"}:{}),response:{reply:"",citations:[],proposedMutations:[],runtimeMetadata:{usage:runtimeUsage(session.usage()),model:session.selection.modelRef,responseId:reply.responseId}}},db);
    return {value:choices??[],valid};
   },
  });
  selected=groundedSelection(units,routed.value);method="model-selected-extractive";
 }catch{
  // A deterministic extractive fallback cannot invent facts or repeat a paid unknown attempt.
  await fence(db,userId,token,plan);
 }
 await fence(db,userId,token,plan);
 const published=await db.rpc("om_publish_agent_summary",{
  p_user_id:userId,p_token:token,p_conversation:plan.conversationId,p_revision:plan.revision,p_level:plan.level,p_input_key:plan.inputKey,
  p_messages:plan.messageIds,p_children:plan.childIds,p_method:method,
  p_selections:selected.map(u=>({messageId:u.messageId,start:u.start,end:u.end,text:u.text})),
 });
 if(published.error)throw new Error("MEMORY_SUMMARY_PUBLICATION_FAILED");
 return true;
}
export async function processAgentMemoryBatch(userId?:string,db:DB=createSupabaseAdmin()){
 const claimed=await db.rpc("om_claim_agent_memory_work",{p_user_id:userId,p_limit:1});
 if(claimed.error)throw new Error("MEMORY_MAINTENANCE_UNAVAILABLE");
 const jobs=claimed.data??[];let indexed=0,passages=0,summaries=0;
 for(const job of jobs){
  try{
   // Without an embedding model (the desktop app has none yet) memory search matches plain text, so
   // there is nothing to index; the conversation summaries below must still run.
   const result=memoryEmbeddingConfig()?await refreshAgentMemoryIndex(job.user_id,db,{token:job.token,generation:job.generation}):{indexed:0,passages:0,remaining:0};
   indexed+=result.indexed;passages+=result.passages;
   await fence(db,job.user_id,job.token);
   const summary=await summarize(job.user_id,job.token,db);summaries+=summary?1:0;
   const finish=await db.rpc("om_finish_agent_memory_work",{p_user_id:job.user_id,p_token:job.token,p_generation:job.generation,p_more:result.remaining>0||summary});
   if(finish.error||finish.data!==true)throw new Error("MEMORY_LEASE_LOST");
  }catch(error){
   const code=error instanceof Error&&/^[A-Z_]{5,100}$/.test(error.message)?error.message:"MEMORY_MAINTENANCE_FAILED";
   await db.rpc("om_finish_agent_memory_work",{p_user_id:job.user_id,p_token:job.token,p_generation:job.generation,p_more:true,p_error:code});
   throw new Error(code);
  }
 }
 return {processed:jobs.length,indexed,passages,summaries};
}
