import { executeProjectChat, parseProjectChatContext } from "./project-chat";
import { parseTodayScope } from "@/lib/today-context";
import { validateManagerChatAttachments } from "./manager-chat-attachments";
import { isAppLocale, localizedCopy } from "@/lib/preferences";
import { normalizeUpdatesAction, persistedUpdatesAction } from "@/lib/updates-compat";
import { finalizeAgentChatTurn } from './workspace-store';
import type { AgentRequestPayload } from "@/lib/types";
import { isChatActivity, type ChatActivity, type ManagerChatRun } from "@/lib/manager-chat-runs";
import { createSupabaseAdmin } from "./supabase-admin";
import { executeAgentRequest } from "./agent-chat-service";
import { requireAiAccess } from "./ai-capabilities";
type DB = ReturnType<typeof createSupabaseAdmin>;
type Row = { id: string; user_id: string; conversation_id: string; client_turn_id: string; turn_id: string; payload: AgentRequestPayload; status: ManagerChatRun["status"]; updated_at: string; execution_started_at: string | null; lease_token: string; lease_expires_at:string; error_code: string | null; failure_code?: string | null; locale?: string | null; activity?: string | null; workspace_changes?: import("@/lib/chat-workspace-changes").ChatWorkspaceChanges | null };
async function checked<T>(query: PromiseLike<{data:T|null;error:{message:string}|null}>):Promise<T|null>{const r=await query;if(r.error)throw new Error(r.error.message);return r.data;}
function failureMessage(code?: string | null, locale?: string) {
 if(code === "context_unavailable") return localizedCopy(locale, "Manager could not load the conversation context. Your submitted message is saved.", "无法读取对话上下文。你提交的消息已保存。", "会話の内容を読み込めませんでした。送信したメッセージは保存されています。");
 if(code === "capacity_wait" || code === "rate_limited") return localizedCopy(locale, "Manager is busy right now. Your submitted message is saved; please try again shortly.", "管理助手暂时繁忙。你提交的消息已保存，请稍后重试。", "マネージャーは現在混み合っています。メッセージは保存されています。少し待ってからお試しください。");
 return localizedCopy(locale, "Manager could not complete this request. Your submitted message is saved.", "管理助手未能完成此请求。你提交的消息已保存。", "リクエストを完了できませんでした。送信したメッセージは保存されています。");
}
function view(value: Row | Row[]): ManagerChatRun { const row=Array.isArray(value)?value[0]:value;if(!row?.id||!row.status)throw new Error("CHAT_ADMISSION_FAILED");return {id:row.id,conversationId:row.conversation_id,clientTurnId:row.client_turn_id,status:row.status,updatedAt:row.updated_at,...(row.status==="running"&&isChatActivity(row.activity)?{activity:row.activity}:{}),...(row.workspace_changes?{workspaceChanges:row.workspace_changes}:{}),retryable:row.status==="failed"&&!row.execution_started_at,...(row.error_code?{error:row.status==="interrupted"?localizedCopy(row.locale ?? row.payload?.locale, "Execution was interrupted. Its outcome could not be confirmed; review the conversation before starting another request.", "执行已中断，结果无法确认。发起新请求前请查看对话。", "処理が中断され、結果を確認できませんでした。新しいリクエストを送る前に会話をご確認ください。"):failureMessage(row.failure_code, row.locale ?? row.payload?.locale)}:{})}; }
export async function enqueueManagerChat(userId:string,payload:AgentRequestPayload,db:DB=createSupabaseAdmin()) {
 await requireAiAccess(userId, undefined, "chat");
 if(!payload || typeof payload!=="object")throw new Error("CHAT_INVALID_INPUT");
 const action = normalizeUpdatesAction(payload);
 if (!action.valid) throw new Error("CHAT_INVALID_INPUT");
 payload = { ...payload, updatesAction: action.action };
 const chatAttachments = validateManagerChatAttachments(payload.chatAttachments);
 if (chatAttachments.length && (!payload.replyToMessageId || payload.mode !== "chat")) throw new Error("CHAT_INVALID_INPUT");
 if(payload.reviewOnly!==undefined&&typeof payload.reviewOnly!=="boolean")throw new Error("CHAT_INVALID_INPUT");
 if(payload.reviewProposalId!==undefined&&(!payload.reviewOnly||!isUuid(payload.reviewProposalId)))throw new Error("CHAT_INVALID_INPUT");
 if(payload.locale!==undefined&&!isAppLocale(payload.locale))throw new Error("CHAT_INVALID_INPUT");
 if(payload.clientTimeZone!==undefined&&(typeof payload.clientTimeZone!=="string"||payload.clientTimeZone.length>100))throw new Error("CHAT_INVALID_INPUT");
 // Do not persist caller snapshots, client-authored evidence, credentials or unknown fields.
 if ([payload.projectChat, payload.todayChat].filter(Boolean).length > 1) throw new Error("CHAT_INVALID_INPUT");
 let todayChat; try { todayChat = payload.todayChat ? parseTodayScope(payload.todayChat) : undefined; } catch { throw new Error("CHAT_INVALID_INPUT"); }
 const input = { ...(payload.reviewOnly?{reviewOnly:true,...(payload.reviewProposalId?{reviewProposalId:payload.reviewProposalId}:{})}:{}), ...(todayChat ? {todayChat} : {}), ...(payload.projectChat ? {projectChat:parseProjectChatContext(payload.projectChat)} : {}), mode:"chat", conversationId:payload.conversationId,clientTurnId:payload.clientTurnId,userMessage:payload.userMessage,...(payload.replyToMessageId?{replyToMessageId:payload.replyToMessageId}:{}),...persistedUpdatesAction(payload.updatesAction),...(payload.clientTimeZone?{clientTimeZone:payload.clientTimeZone}:{}),...(payload.locale?{locale:payload.locale}:{}) };
 if(payload.mode!=="chat"||typeof payload.userMessage!=="string"||!payload.userMessage.trim()||payload.userMessage.length>24000||typeof payload.clientTurnId!=="string"||payload.clientTurnId.length>128||!payload.clientTurnId||!isUuid(payload.conversationId)|| (payload.replyToMessageId!==undefined&&!isUuid(payload.replyToMessageId)) || (payload.updatesAction!==undefined&&(payload.updatesAction!=="draft"||!payload.replyToMessageId))) throw new Error("CHAT_INVALID_INPUT");
 const row=await checked(db.rpc("om_enqueue_manager_chat",{p_user_id:userId,p_conversation_id:payload.conversationId!,p_client_turn_id:payload.clientTurnId,p_payload:{...input,...(chatAttachments.length?{chatAttachments}:{})}}));
 if(!row)throw new Error("CHAT_ADMISSION_FAILED");return view(row as unknown as Row);
}
export async function listManagerChatRuns(userId:string,db:DB=createSupabaseAdmin(),id?:string,conversationId?:string) {
 if(id&&!isUuid(id)) return [];
 await checked(db.rpc("om_recover_manager_chats",{p_user_id:userId}));
 let q=db.from("manager_chat_runs").select("id,conversation_id,client_turn_id,status,updated_at,execution_started_at,error_code,failure_code:result->>code,activity:result->>activity,workspace_changes:result->workspaceChanges,locale:payload->>locale").eq("user_id",userId);
 if(id)q=q.eq("id",id);
 if(conversationId)q=q.eq("conversation_id",conversationId);
 const rows=await checked(q.order("created_at",{ascending:false}).limit(100));
 return ((rows??[]) as unknown as Row[]).map(view);
}
export async function retryManagerChat(userId:string,id:string,db:DB=createSupabaseAdmin()) {await requireAiAccess(userId, undefined, "chat");if(!isUuid(id))throw new Error("CHAT_INVALID_INPUT");const row=await checked(db.rpc("om_retry_manager_chat",{p_user_id:userId,p_id:id}));return view(row as unknown as Row);}
export async function processManagerChatRun(id?:string,db:DB=createSupabaseAdmin()) {
 const rows=await checked(db.rpc("om_claim_manager_chat",{p_id:id??null})) as unknown as Row[]|null;
 const job=rows?.[0];if(!job)return {processed:0};
 const fence=async(start=false)=>{const active=await checked(db.rpc("om_fence_manager_chat",{p_id:job.id,p_token:job.lease_token,p_start:start}));if(active!==true)throw new Error("CHAT_LEASE_LOST");};
 console.info("[manager-chat] started",{runId:job.id,clientTurnId:job.client_turn_id});
 let lastActivity: ChatActivity | undefined;
 const reportActivity = async (activity: ChatActivity) => {
  if (activity === lastActivity) return;
  try {
   // During execution, result carries only the public phase. Finalization replaces it.
   await checked(db.from("manager_chat_runs").update({result:{activity}})
    .eq("id",job.id).eq("user_id",job.user_id).eq("status","running")
    .eq("lease_token",job.lease_token).gt("lease_expires_at",new Date().toISOString())
    .not("execution_started_at","is",null));
   lastActivity = activity;
  } catch {
   console.warn("[manager-chat] activity update unavailable",{runId:job.id});
  }
 };
 try {
  const reportWorkspaceChanges=async(changes:import("@/lib/chat-workspace-changes").ChatWorkspaceChanges)=>{
   await fence();
   await checked(db.from("manager_chat_runs").update({result:{workspaceChanges:changes}})
    .eq("id",job.id).eq("user_id",job.user_id).eq("status","running")
    .eq("lease_token",job.lease_token).gt("lease_expires_at",new Date().toISOString()));
  };
  const response=job.payload.projectChat ? new Response(JSON.stringify(await executeProjectChat(job,fence,db)),{headers:{"Content-Type":"application/json"}}) : await executeAgentRequest(new Request("http://internal/manager-chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(job.payload)}),{userId:job.user_id,turnId:job.turn_id,runId:job.id,deadlineMs:Date.parse(job.lease_expires_at),beforeExecution:()=>fence(true),assertActive:()=>fence(),reportActivity,reportWorkspaceChanges});
  const result=await response.json();
  await checked(db.rpc("om_finish_manager_chat",{p_id:job.id,p_token:job.lease_token,p_result:result,p_succeeded:response.ok}));
  console.info("[manager-chat] finished",{runId:job.id,status:response.status});
 } catch { // Unknown outcomes are not replayed. Expired owners cannot publish a result.
  if(job.payload.projectChat){try{await fence();await finalizeAgentChatTurn(job.user_id,job.turn_id,"failed",undefined,"Project chat failed.");}catch{/* Expired execution owners cannot finalize. */}}
  await checked(db.rpc("om_finish_manager_chat",{p_id:job.id,p_token:job.lease_token,p_result:{error:"Chat execution failed.",runId:job.id},p_succeeded:false}));
 }
 return {processed:1};
}
function isUuid(value:unknown):value is string{return typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);}
