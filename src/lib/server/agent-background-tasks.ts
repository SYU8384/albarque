import { localizedCopy } from "@/lib/preferences";
import {selectAgentTaskBackend} from "./agent-task-routing";
import {isEmailInvestigationRequest,retrieveEmailEvidence,evidenceChatContext} from "./email-evidence";
import {createSupabaseAdmin} from "./supabase-admin";
import {requireAiAccess} from "./ai-capabilities";
import {openCodeTenant,openCodeExecutor,openCodeTaskIds,openCodeProviderId} from "./opencode-executor";
import {createNativeAgentRuntime} from "./native-agent-runtime";
import {resolveAgentInvocation} from "./agent-invocation";
import {guardGeneratedEmailDrafts} from "./email-draft-quality";
import {normalizeRuntimeUsage} from "../agent-usage-normalization";
import {recordAgentUsageEvent} from "./agent-usage";
import {recordTaskSpendStep} from "./task-spend-store";
import {getWorkspaceForUser} from "./workspace-store";
import {prepareAgentMemory} from "./agent-memory";
import {buildAgentInput} from "../agent-runtime-prompt";
import {isValidAgentWorkflowOutput,parseAgentResponse} from "../agent-policy";
import {getLlmSnapshot} from "./llm-admin-store";
import {planLlmCandidates} from "../llm-routing";
import type {AgentTask,AgentTaskStatus} from "../agent-execution";
type DB=ReturnType<typeof createSupabaseAdmin>;
export type TaskRow={id:string;user_id:string;conversation_id:string;parent_id:string|null;client_task_id:string;title:string;prompt:string;backend:"native"|"opencode";status:AgentTaskStatus;progress:string;result_payload:{reply?:string}|null;error_code:string|null;runtime_session_id:string|null;runtime_config:{providerID:string;id:string;connectionId:string;version:number;modelId:string;routeVersion:number}|null;runtime_prompt_started_at:string|null;runtime_prompt_confirmed_at:string|null;llm_lease_id:string|null;lease_token:string;lease_expires_at:string;deadline_at:string;created_at:string;updated_at:string};
function view(row:TaskRow, locale?: string):AgentTask {
 const statuses: Record<string, [string, string]> = {
  Queued: ["排队中", "待機中"],
  Working: ["处理中", "処理中"],
  "Waiting for model capacity": ["等待模型资源", "モデルの空き待ち"],
  "Starting execution": ["正在启动", "処理を開始しています"],
  "Running in background": ["正在后台运行", "バックグラウンドで実行中"],
  "Connection interrupted; checking saved execution": ["连接已中断，正在检查任务状态", "接続が切れたため、保存されたタスクの状態を確認しています"],
  Completed: ["已完成", "完了"],
  Canceled: ["已取消", "キャンセル済み"],
  "Needs attention": ["待处理", "要確認"],
 };
 const translation=statuses[row.progress];
 const progress=translation?localizedCopy(locale,row.progress,...translation):row.progress;
 return {id:row.id,conversationId:row.conversation_id,parentId:row.parent_id,title:row.title,status:row.status,progress,result:row.result_payload?.reply??null,error:row.error_code?localizedCopy(locale,"Task needs attention. Review its status before starting another request.","此任务需要处理。发起新请求前请查看任务状态。","タスクの確認が必要です。新しいリクエストを送る前に状態をご確認ください。"):null,createdAt:row.created_at,updatedAt:row.updated_at};}
async function checked<T>(query:PromiseLike<{data:T|null;error:{message:string}|null}>){const r=await query;if(r.error){const code=r.error.message.match(/\bTASK_[A-Z_]+\b/)?.[0];throw new Error(code??"TASK_STORAGE_UNAVAILABLE");}return r.data;}
export function taskInput(value:unknown){
  const p=value as Record<string,unknown>;
  if(!p||typeof p!=="object"||Array.isArray(p)||typeof p.conversationId!=="string"||!uuid(p.conversationId)||typeof p.clientTaskId!=="string"||p.clientTaskId.length<1||p.clientTaskId.length>128||typeof p.prompt!=="string"||!p.prompt.trim()||p.prompt.length>24000||Object.keys(p).some(key=>!["conversationId","clientTaskId","prompt","parentId"].includes(key))||(p.parentId!==undefined&&(typeof p.parentId!=="string"||!uuid(p.parentId))))throw new Error("TASK_INVALID_INPUT");
  return {conversationId:p.conversationId,clientTaskId:p.clientTaskId,prompt:p.prompt,parentId:p.parentId as string|undefined};
}
export async function enqueueAgentTask(userId:string,input:unknown,db:DB=createSupabaseAdmin(),locale?:string){
  await requireAiAccess(userId);const p=taskInput(input);
  // Preserve the admitted executor on retries even after operator configuration changes.
  const saved=await checked(db.from("agent_background_tasks").select("backend").eq("user_id",userId).eq("client_task_id",p.clientTaskId).maybeSingle());
  const previous=saved as {backend:"native"|"opencode"}|null;
  let backend=previous?.backend;
  if(!backend){
    const selection=planLlmCandidates(await getLlmSnapshot(true),"chat")[0];
    backend=selectAgentTaskBackend(userId,undefined,selection?{provider:selection.connection.provider,modelKey:selection.model.model_key}:undefined);
  }
  const row=await checked(db.rpc("om_enqueue_agent_task",{p_user_id:userId,p_conversation_id:p.conversationId,p_client_task_id:p.clientTaskId,p_prompt:p.prompt,p_backend:backend,p_parent_id:p.parentId??null}));
  if(!row)throw new Error("TASK_ADMISSION_FAILED");return view(row as unknown as TaskRow,locale);
}
export async function listAgentTasks(userId:string,db:DB=createSupabaseAdmin(),locale?:string){
  const rows=await checked(db.from("agent_background_tasks").select("*").eq("user_id",userId).order("created_at",{ascending:false}).limit(100));return ((rows??[]) as unknown as TaskRow[]).map(row=>view(row,locale));
}
export async function cancelAgentTask(userId:string,id:string,db:DB=createSupabaseAdmin()){
  if(!uuid(id))throw new Error("TASK_INVALID_INPUT");
  const {data:owned,error}=await db.from("agent_background_tasks").select("id").eq("user_id",userId).eq("id",id).maybeSingle();
  if(error||!owned)throw new Error("TASK_NOT_FOUND");
  await checked(db.rpc("om_cancel_agent_task",{p_user_id:userId,p_id:id}));return true;
}
export async function processAgentTaskBatch(limit=2,db:DB=createSupabaseAdmin()){
  const rows=await checked(db.rpc("om_claim_agent_tasks",{p_limit:Math.min(4,Math.max(1,limit))}));
  await Promise.all(((rows??[]) as unknown as TaskRow[]).map(job=>processClaimedAgentTask(job,db)));
  return {processed:Array.isArray(rows)?rows.length:0};
}
export async function processClaimedAgentTask(job:TaskRow,db:DB=createSupabaseAdmin()){
  const finish=async(status:"succeeded"|"failed"|"interrupted"|"canceled",result:unknown=null,error:string|null=null)=>checked(db.rpc("om_finish_agent_task",{p_id:job.id,p_token:job.lease_token,p_status:status,p_result:result as never,p_error:error}));
  const update=async(patch:Record<string,unknown>)=>{
    const rows=await checked(db.from("agent_background_tasks").update({...patch,updated_at:new Date().toISOString()}).eq("id",job.id).eq("user_id",job.user_id).eq("lease_token",job.lease_token).in("status",["running","cancel_requested"]).gt("lease_expires_at",new Date().toISOString()).select("id"));
    if(!rows?.length)throw new Error("TASK_LEASE_LOST");
    Object.assign(job,patch);
  };
  try{
    await requireAiAccess(job.user_id);
    const expired=Date.parse(job.deadline_at)<=Date.now();
    if(job.backend==="native"){
      if(job.status==="cancel_requested"||expired){await finish("canceled");return;}
      if(job.runtime_prompt_started_at){await finish("interrupted",null,"NATIVE_OUTCOME_UNKNOWN");return;}
      await update({runtime_prompt_started_at:new Date().toISOString(),progress:"Working"});
      const controller=new AbortController();let canceled=false;
      const poll=setInterval(()=>{void Promise.resolve(db.from("agent_background_tasks").select("status,lease_token").eq("id",job.id).eq("user_id",job.user_id).maybeSingle()).then(({data,error})=>{if(data?.status==="cancel_requested")canceled=true;if(error||!data||data.status!=="running"||data.lease_token!==job.lease_token)controller.abort();}).catch(()=>controller.abort());},2000);
      try{
        const workspace=await getWorkspaceForUser(job.user_id);
        const emailChatContext=isEmailInvestigationRequest(job.prompt)?evidenceChatContext(await retrieveEmailEvidence(job.user_id,{query:job.prompt,workspace})):undefined;
        const invocation=await resolveAgentInvocation(job.user_id,{runtime:createNativeAgentRuntime(),workspace});
        const result=await invocation.run({mode:"chat",conversationId:job.conversation_id,userMessage:job.prompt,emailChatContext,workspaceSnapshot:workspace},{beforeInference:async()=>{const r=await db.from("agent_background_tasks").select("status,lease_token,lease_expires_at").eq("id",job.id).eq("user_id",job.user_id).maybeSingle();if(r.error||!r.data||r.data.status!=="running"||r.data.lease_token!==job.lease_token||Date.parse(r.data.lease_expires_at)<=Date.now())throw new Error("TASK_LEASE_LOST");},abortSignal:controller.signal,timeoutMs:Math.max(1,Math.min(240000,Date.parse(job.deadline_at)-Date.now())),automaticInference:false,usageContext:{taskId:job.id}});
        await recordAgentUsageEvent({userId:job.user_id,mode:"chat",source:"chat",runtimeId:"native",contextIds:{jobId:job.id},response:result});
        if(controller.signal.aborted){await finish(canceled?"canceled":"interrupted",null,canceled?null:"TASK_EXECUTION_INTERRUPTED");return;}
        if(result.error){await finish("interrupted",null,"NATIVE_EXECUTION_FAILED");return;}
        await finish("succeeded",result);
      }finally{clearInterval(poll);}
      return;
    }
    const tenant=openCodeTenant(job.user_id);const executor=openCodeExecutor(tenant);
    const sessionId=job.runtime_session_id??openCodeTaskIds(job.id).sessionId;
    if(job.status==="cancel_requested"||expired){
      if(job.runtime_session_id){await executor.verify(sessionId,job.id,job.user_id);await executor.interrupt(sessionId);}
      await finish("canceled");return;
    }
    if(!job.runtime_session_id||!job.runtime_prompt_started_at){
      const snapshot=await getLlmSnapshot(true);const selection=planLlmCandidates(snapshot,"chat")[0];
      if(!job.runtime_config&&!selection)throw new Error("TASK_MODEL_UNAVAILABLE");
      const config=job.runtime_config??{providerID:openCodeProviderId(tenant,selection.connection.runtime_ref,selection.connection.applied_version),id:selection.model.model_key,connectionId:selection.connection.id,version:selection.connection.applied_version,modelId:selection.model.id,routeVersion:selection.routeVersion};
      if(!config.providerID)throw new Error("OPENCODE_PROVIDER_SETUP_REQUIRED");
      const current=snapshot.connections.find(c=>c.id===config.connectionId&&c.applied_version===config.version&&c.enabled);
      if(!current)throw new Error("TASK_MODEL_CONFIGURATION_CHANGED");
      const lease=job.llm_lease_id??await checked(db.rpc("om_claim_llm_lease",{p_connection_id:config.connectionId,p_version:config.version,p_seconds:1800}));
      if(!lease){await update({progress:"Waiting for model capacity",lease_expires_at:new Date(Date.now()+30000).toISOString()});return;}
      await update({runtime_session_id:sessionId,runtime_config:config,llm_lease_id:lease,progress:"Starting execution"});
      try{await executor.create(job.id,job.user_id,job.title,{providerID:config.providerID,id:config.id});}
      catch(error){if(!(error instanceof Error&&error.message==="OPENCODE_CONFLICT"))throw error;}
      job.runtime_session_id=sessionId;
    }
    await executor.verify(sessionId,job.id,job.user_id);
    if(!job.runtime_prompt_started_at){
      const workspace=await getWorkspaceForUser(job.user_id);const memory=await prepareAgentMemory(job.user_id,job.conversation_id,job.prompt);
      await update({runtime_prompt_started_at:new Date().toISOString(),progress:"Running in background"});
      await executor.prompt(sessionId,job.id,buildAgentInput({mode:"chat",userMessage:job.prompt,workspaceSnapshot:workspace},"native")+"\nExecution reference: "+job.id+"\nProduct-owned source evidence:\n"+memory);
      await update({runtime_prompt_confirmed_at:new Date().toISOString()});
    }else if(!job.runtime_prompt_confirmed_at){
      if(!await executor.hasPrompt(sessionId,job.id)){await executor.interrupt(sessionId);await finish("interrupted",null,"OPENCODE_ADMISSION_UNKNOWN");return;}
      await update({runtime_prompt_confirmed_at:new Date().toISOString()});
    }
    const state=await executor.poll(sessionId);
    if(state.state==="succeeded"){
      if(!isValidAgentWorkflowOutput("chat",state.text)){
        await recordTaskSpendStep({userId:job.user_id,taskKind:"agent_background_task",taskId:job.id,workflow:"chat",backend:"opencode",status:"failed",startedAt:job.runtime_prompt_started_at??job.created_at,finishedAt:new Date().toISOString(),wallDurationMs:Math.max(0,Date.now()-Date.parse(job.runtime_prompt_started_at??job.created_at))||0});
        await finish("failed",null,"OPENCODE_INVALID_OUTPUT");return;
      }
      const parsed=parseAgentResponse(state.text);
      const result=await guardGeneratedEmailDrafts(parsed,{mode:"chat",userMessage:job.prompt},async()=>({reply:"",citations:[],proposedMutations:[],error:"BACKGROUND_REVIEW_UNAVAILABLE"}),0);
      result.runtimeMetadata={...result.runtimeMetadata,connectionId:job.runtime_config?.connectionId,modelId:job.runtime_config?.modelId,model:job.runtime_config?.id,usage:normalizeRuntimeUsage({input_tokens:state.usage?.input,output_tokens:state.usage?.output})};
      await recordAgentUsageEvent({userId:job.user_id,mode:"chat",source:"chat",runtimeId:"opencode",contextIds:{jobId:job.id},response:result});
      const finishedAt=new Date().toISOString();
      const startedMs=Date.parse(job.runtime_prompt_started_at??job.created_at);
      await recordTaskSpendStep({
        userId:job.user_id,
        taskKind:"agent_background_task",
        taskId:job.id,
        workflow:"chat",
        backend:"opencode",
        status:"succeeded",
        startedAt:job.runtime_prompt_started_at??job.created_at,
        finishedAt,
        wallDurationMs:Number.isFinite(startedMs)?Math.max(0,Date.now()-startedMs):null,
        inputTokens:result.runtimeMetadata.usage?.inputTokens??0,
        outputTokens:result.runtimeMetadata.usage?.outputTokens??0,
        totalTokens:result.runtimeMetadata.usage?.totalTokens??0
      });
      await finish("succeeded",result);
    }else if(state.state==="running")await update({progress:"Running in background",lease_expires_at:new Date(Date.now()+5000).toISOString()});
    else{
      const finishedAt=new Date().toISOString();
      const startedMs=Date.parse(job.runtime_prompt_started_at??job.created_at);
      await recordTaskSpendStep({
        userId:job.user_id,
        taskKind:"agent_background_task",
        taskId:job.id,
        workflow:"chat",
        backend:"opencode",
        status:state.state==="interrupted"?"interrupted":"failed",
        startedAt:job.runtime_prompt_started_at??job.created_at,
        finishedAt,
        wallDurationMs:Number.isFinite(startedMs)?Math.max(0,Date.now()-startedMs):null
      });
      await finish(state.state,null,"OPENCODE_EXECUTION_"+state.state.toUpperCase());
    }
  }catch(error){
    const code=error instanceof Error?error.message:"TASK_EXECUTION_FAILED";
    if(code==="TASK_LEASE_LOST")return;
    // Unknown remote outcomes are never resubmitted. A persisted remote session is polled on the next lease.
    if(job.backend==="opencode"&&job.runtime_session_id&&code==="OPENCODE_REQUEST_UNCONFIRMED"){
      await update({progress:"Connection interrupted; checking saved execution",lease_expires_at:new Date(Date.now()+15000).toISOString()}).catch(()=>{});return;
    }
    if(job.backend==="opencode"){
      const finishedAt=new Date().toISOString();
      const startedMs=Date.parse(job.runtime_prompt_started_at??job.created_at);
      await recordTaskSpendStep({
        userId:job.user_id,
        taskKind:"agent_background_task",
        taskId:job.id,
        workflow:"chat",
        backend:"opencode",
        status:job.runtime_prompt_started_at?"interrupted":"failed",
        startedAt:job.runtime_prompt_started_at??job.created_at,
        finishedAt,
        wallDurationMs:Number.isFinite(startedMs)?Math.max(0,Date.now()-startedMs):null
      });
    }
    await finish(job.runtime_prompt_started_at?"interrupted":"failed",null,code).catch(()=>{});
  }
}
function uuid(value:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);}
