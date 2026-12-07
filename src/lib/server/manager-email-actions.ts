import {createStandaloneEmailDraft, getEmailDraftSnapshot, savePendingEmailDraftFromManual, sendEmailDraft, updateEmailDraft} from "./email-drafts";
import {enqueueEmailSend, safeSendEnabled} from "./email-send-queue";
import {createSupabaseAdmin} from "./supabase-admin";
import type {AgentResponsePayload, PendingEmailDraft} from "@/lib/types";

export type ManagerEmailAction =
 | {kind:"save_email_draft";mode:"new"|"reply"|"update";body:string;subject?:string;clientDraftId?:string;draftId?:string;messageId?:string;expectedUpdatedAt?:string;accountId?:string;toEmails?:string[];ccEmails?:string[];bccEmails?:string[]}
 | {kind:"send_email_draft";draftId:string;expectedUpdatedAt:string};
type ManagerEmailReceipt = {status:"draft_saved"|"sent"|"queued"|"unknown"|"failed";draftId:string;subject?:string;updatedAt?:string;sendAt?:string};
export type ManagerActionResponse = AgentResponsePayload & {managerEmailActions?:ManagerEmailAction[];emailActions?:ManagerEmailReceipt[]};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const string=(v:unknown,max:number)=>typeof v==="string"&&v.length<=max;
const addresses=(v:unknown)=>Array.isArray(v)&&v.length<=20&&v.every(a=>typeof a==="string"&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a)&&a.length<=254);
export function parseManagerEmailAction(value:unknown):ManagerEmailAction {
 if(!record(value))throw new Error("MANAGER_ACTION_INVALID");
 const keys=value.kind==="send_email_draft"?["kind","draftId","expectedUpdatedAt"]:["kind","mode","body","subject","clientDraftId","draftId","messageId","expectedUpdatedAt","accountId","toEmails","ccEmails","bccEmails"];
 if(Object.keys(value).some(k=>!keys.includes(k)))throw new Error("MANAGER_ACTION_INVALID");
 for(const key of ["clientDraftId","draftId","messageId","accountId"])if(value[key]!==undefined&&(typeof value[key]!=="string"||!uuid.test(value[key])))throw new Error("MANAGER_ACTION_INVALID");
 if(value.expectedUpdatedAt!==undefined&&(typeof value.expectedUpdatedAt!=="string"||!(value.expectedUpdatedAt==="prepared"||Number.isFinite(Date.parse(value.expectedUpdatedAt)))))throw new Error("MANAGER_ACTION_INVALID");
 if(value.kind==="send_email_draft"&&typeof value.draftId==="string"&&typeof value.expectedUpdatedAt==="string")return value as ManagerEmailAction;
 if(value.kind!=="save_email_draft"||!["new","reply","update"].includes(String(value.mode))||!string(value.body,30000)||!String(value.body).trim()||(value.subject!==undefined&&!string(value.subject,998)))throw new Error("MANAGER_ACTION_INVALID");
 for(const key of ["toEmails","ccEmails","bccEmails"])if(value[key]!==undefined&&!addresses(value[key]))throw new Error("MANAGER_ACTION_INVALID");
 if(value.mode==="new"&&!value.clientDraftId||value.mode==="reply"&&!value.messageId||value.mode==="update"&&(!value.draftId||!value.expectedUpdatedAt))throw new Error("MANAGER_ACTION_INVALID");
 return value as ManagerEmailAction;
}
/** Only the current authenticated user's instruction can authorize a send. */
function immediateSendCommand(message:string) {
 const text=message.replace(/```[\s\S]*?```/g, "").replace(/^>.*$/gm, "").trim();
 return /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:send|email)\b|^(?:发送|发出|送信して)/i.test(text)
  && !/\b(?:don['’]?t|do not|never|not yet|later|tomorrow|schedule|maybe|perhaps|should|if)\b|[?？]|\b(?:tonight|next week|next month|this evening)\b|\b(?:at|on)\s+\d|\bin\s+(?:an?|\d+|one|two|three|ten)\s+(?:minute|hour|day|week)/i.test(text);
}
function draftCommand(message:string,mode:string) {
 const command=message.trim().replace(/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, "");
 if(mode==="update"&&!/^(?:revise|edit|update|make|save)\b/i.test(command))return false;
 if(mode==="reply"&&/^(?:send|email)\b/i.test(command)&&! /\b(?:saying|say|tell|write|draft|compose)\b/i.test(command))return false;
 return /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:draft|compose|write|save|revise|edit|update|make|send|email)\b|^(?:草稿|起草|修改|保存|下書き|書いて|修正)/i.test(message.trim())
  && !/\b(?:do not save|don['’]?t save|preview only|never save)\b/i.test(message);
}
async function conversationDraft(userId:string,conversationId?:string) {
 if(!conversationId)return undefined;
 const {data,error}=await createSupabaseAdmin().from("manager_conversation_messages").select("metadata").eq("user_id",userId).eq("conversation_id",conversationId).eq("role","assistant").order("created_at",{ascending:false}).limit(1).maybeSingle();
 if(error)throw new Error("MANAGER_DRAFT_CONTEXT_UNAVAILABLE");
 const metadata=data?.metadata;return record(metadata)&&typeof metadata.emailDraftId==="string"?metadata.emailDraftId:undefined;
}
export class ManagerEmailActionFailure extends Error {
 constructor(public readonly receipts:ManagerEmailReceipt[],public readonly cause:unknown){super("MANAGER_EMAIL_ACTION_FAILED");}
}
export async function applyManagerEmailActions(userId:string,raw:ManagerEmailAction[],context:{message:string;conversationId?:string;beforeWrite?:()=>Promise<void>}) {
 if(!Array.isArray(raw)||raw.length>4)throw new Error("MANAGER_ACTION_INVALID");
 const actions=raw.map(parseManagerEmailAction),receipts:ManagerEmailReceipt[]=[],saved=new Map<string,PendingEmailDraft>();
 for(const action of actions){
  let sendStarted=false;
  try {
  await context.beforeWrite?.();
  if(action.kind==="save_email_draft"){
   if(!draftCommand(context.message,action.mode))throw new Error("MANAGER_DRAFT_AUTHORIZATION_REQUIRED");
   let draft:PendingEmailDraft;
   if(action.mode==="new") draft=await createStandaloneEmailDraft({userId,clientDraftId:action.clientDraftId,accountId:action.accountId,toEmails:action.toEmails,ccEmails:action.ccEmails,bccEmails:action.bccEmails,subject:action.subject,body:action.body});
   else if(action.mode==="reply") draft=await savePendingEmailDraftFromManual({userId,messageId:action.messageId!,suggestedReply:action.body,subject:action.subject,...(action.toEmails?{toEmails:action.toEmails,replyMode:"custom" as const}:{}),ccEmails:action.ccEmails,bccEmails:action.bccEmails});
   else {
    await updateEmailDraft(userId,action.draftId!,{suggestedReply:action.body,subject:action.subject,toEmails:action.toEmails,ccEmails:action.ccEmails,bccEmails:action.bccEmails,expectedUpdatedAt:action.expectedUpdatedAt});
    const current=await getEmailDraftSnapshot(userId,action.draftId!);if(!current)throw new Error("MANAGER_DRAFT_NOT_FOUND");draft=current;
   }
   saved.set(draft.id,draft);receipts.push({status:"draft_saved",draftId:draft.id,subject:draft.subject,updatedAt:draft.updatedAt});
  }else{
   if(!immediateSendCommand(context.message))throw new Error("MANAGER_SEND_AUTHORIZATION_REQUIRED");
   const draft=saved.get(action.draftId)??await getEmailDraftSnapshot(userId,action.draftId);
   if(!draft)throw new Error("MANAGER_DRAFT_NOT_FOUND");
   const expected=action.expectedUpdatedAt==="prepared"&&saved.has(draft.id)?draft.updatedAt:action.expectedUpdatedAt;
   if(draft.updatedAt!==expected)throw new Error("MANAGER_DRAFT_CHANGED");
   const literalId=context.message.includes(draft.id),contextId=literalId?undefined:await conversationDraft(userId,context.conversationId);
   const recipients=[...(draft.toEmails??[]),...(draft.ccEmails??[]),...(draft.bccEmails??[])];
   const newAddressed=saved.has(draft.id)&&recipients.length>0&&recipients.every(address=>context.message.toLowerCase().includes(address.toLowerCase()));
   if(!literalId&&contextId!==draft.id&&!newAddressed)throw new Error("MANAGER_SEND_TARGET_REQUIRED");
   if(["sent","delivered","bounced","complained"].includes(draft.state)){receipts.push({status:"sent",draftId:draft.id,subject:draft.subject});continue;}
   if(!["draft","failed"].includes(draft.state))throw new Error("MANAGER_SEND_STATUS_UNCERTAIN");
   await context.beforeWrite?.();
   sendStarted=true;
   if(safeSendEnabled()){
    const queue=await enqueueEmailSend(userId,draft.id,{expectedUpdatedAt:expected});
    receipts.push({status:queue.state==="completed"?"sent":queue.state==="pending"?"queued":queue.state==="failed"||queue.state==="cancelled"?"failed":"unknown",draftId:draft.id,subject:draft.subject,sendAt:queue.sendAt});
   }else{
    const result=await sendEmailDraft(userId,draft.id,{expectedUpdatedAt:expected});
    if(!result?.sentAt)throw new Error("MANAGER_SEND_STATUS_UNCERTAIN");
    receipts.push({status:"sent",draftId:draft.id,subject:draft.subject});
   }
  }
  }catch(error){if(sendStarted&&action.kind==="send_email_draft")receipts.push({status:"unknown",draftId:action.draftId});throw new ManagerEmailActionFailure(receipts,error);}
 }
 return receipts;
}
