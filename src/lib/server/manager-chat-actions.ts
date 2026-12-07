/**
 * Chat action authority and settlement for Manager chat turns.
 *
 * Interface:
 * - resolveChatActionAuthority: before inference, what the user's message authorizes the Agent to execute directly.
 * - planChatMutations: after inference, partition proposed mutations into direct writes and Proposals.
 * - calendarSaveReply / emailActionReply / noActionReply: localized receipts that report verified outcomes.
 * - managerActionIntent / workspaceMutationScopeMatches: shared intent detection used by the native runtime recovery.
 */
import {acceptsUpdateCalendarAction,isExplicitCalendarCommand,isCalendarTimingFollowUp,isAuthorizedCalendarContinuation} from "@/lib/calendar-command";
import {isPersonCardCommand,preparePersonMutations} from "@/lib/chat-person-context";
import {localizedCopy} from "@/lib/preferences";
import type {ProposedWorkspaceMutation,WorkspaceCalendarItem,WorkspaceContact} from "@/lib/types";
import {isExplicitWorkspaceCommand} from "./workspace-mutation-store";
import {createSupabaseAdmin} from "./supabase-admin";

export type ChatActionAuthority={calendarCommand:boolean;continuationCalendarId?:string};

/** Prior authority is read only from the authenticated owner's actual conversation. */
export async function resolveChatActionAuthority(userId:string,message:string,conversationId?:string,replyToMessageId?:string,
 options: { reviewOnly?: boolean; selectedUpdate?: string } = {}):Promise<ChatActionAuthority> {
 if(options.reviewOnly)return {calendarCommand:false};
 if(isExplicitCalendarCommand(message))return {calendarCommand:true};
 const updateAccepted = Boolean(replyToMessageId && options.selectedUpdate &&
  acceptsUpdateCalendarAction(message, options.selectedUpdate.split("\nSelected update conversation")[0]));
 if(!conversationId||!isCalendarTimingFollowUp(message))return {calendarCommand:updateAccepted};
 let query=createSupabaseAdmin().from("manager_conversation_messages").select("role,body,metadata").eq("user_id",userId).eq("conversation_id",conversationId);
 if(replyToMessageId)query=query.eq("metadata->replyTo->>messageId",replyToMessageId);
 const {data,error}=await query.order("created_at",{ascending:false}).limit(8);
 if(error)throw new Error("CALENDAR_COMMAND_CONTEXT_UNAVAILABLE");
 const rows=data??[];
 if(!isAuthorizedCalendarContinuation(message,rows))return {calendarCommand:updateAccepted};
 const previous=rows[0]?.role==="user"?rows[1]:rows[0];
 const items=(previous?.metadata as {calendarReceipt?:{items?:Array<{id:string}>}}|undefined)?.calendarReceipt?.items;
 return items?.length===1&&typeof items[0].id==="string"?{calendarCommand:true,continuationCalendarId:items[0].id}:{calendarCommand:true};
}

const isCalendarMutation=(m:ProposedWorkspaceMutation)=>m.kind==="create_calendar_item"||m.kind==="update_calendar_item";
const isPersonMutation=(m:ProposedWorkspaceMutation)=>m.kind==="create_contact"||m.kind==="update_contact";

export type ChatMutationPlan={directMutations:ProposedWorkspaceMutation[];pendingMutations:ProposedWorkspaceMutation[];personCommand:boolean};

/**
 * Calendar authorization never authorizes unrelated model suggestions; everything not direct becomes a Proposal.
 * New notes are the exception in the other direction: they are saved directly (Phase 4f-iv), while
 * edits to existing notes always become Proposals.
 */
export function planChatMutations(input:{message:string;authority:ChatActionAuthority;calendarItems:readonly WorkspaceCalendarItem[];contacts:readonly WorkspaceContact[];proposed:ProposedWorkspaceMutation[];updateMessageId?:string;requireReview?:boolean}):ChatMutationPlan {
 const {message,authority,calendarItems,contacts}=input;
 const continuationId=authority.continuationCalendarId;
 let proposed=input.updateMessageId?input.proposed.map(m=>m.kind==="create_task"?{...m,task:{...m.task,sourceType:"update" as const,sourceId:input.updateMessageId}}:m):input.proposed;
 if(continuationId){
  if(!calendarItems.some(item=>item.id===continuationId))throw new Error("CALENDAR_EVENT_NOT_FOUND");
  if(proposed.filter(isCalendarMutation).length>1)throw new Error("CALENDAR_TARGET_AMBIGUOUS");
  proposed=proposed.map(m=>{
   if(m.kind==="update_calendar_item"&&m.calendarItemId!==continuationId)throw new Error("CALENDAR_TARGET_MISMATCH");
   if(m.kind!=="create_calendar_item")return m;
   return {id:m.id,kind:"update_calendar_item" as const,calendarItemId:continuationId,patch:{startsAt:m.calendarItem.startsAt,allDay:m.calendarItem.allDay,...(m.calendarItem.endsAt?{endsAt:m.calendarItem.endsAt}:{}),...(m.calendarItem.location?.trim()?{location:m.calendarItem.location}:{})},evidence:m.evidence,reason:m.reason};
  });
 }
 const personCommand=isPersonCardCommand(message,contacts as WorkspaceContact[]);
 proposed=preparePersonMutations(message,contacts as WorkspaceContact[],proposed,personCommand);
 if(input.requireReview)return {directMutations:[],pendingMutations:proposed,personCommand:false};
 const directMutations=(authority.calendarCommand?proposed.filter(isCalendarMutation):isExplicitWorkspaceCommand(message,proposed)?proposed.filter(m=>workspaceMutationScopeMatches(message,m.kind)):[])
  // Edits to an existing note always wait for approval, even when asked for outright.
  .filter(m=>m.kind!=="update_note");
 if(personCommand)for(const m of proposed)if(isPersonMutation(m)&&!directMutations.some(row=>row.id===m.id))directMutations.push(m);
 // A new note is saved directly and linked in the reply, unless it depends on a change that waits for approval.
 for(const m of proposed)if(m.kind==="create_note"&&!directMutations.some(row=>row.id===m.id)&&(m.dependsOnMutationIds??[]).every(id=>directMutations.some(row=>row.id===id)))directMutations.push(m);
 const directIds=new Set(directMutations.map(m=>m.id));
 return {directMutations,pendingMutations:proposed.filter(m=>!directIds.has(m.id)),personCommand};
}

type SyncStatus={status:string};
/** Receipt for directly saved Calendar Items; reports Google Calendar sync only as verified. */
export function calendarSaveReply(input:{locale?:string;message:string;directMutations:ProposedWorkspaceMutation[];savedItems:readonly WorkspaceCalendarItem[];calendarSync:readonly SyncStatus[]}):string {
 const {locale,message,calendarSync}=input;
 const calendarMutations=input.directMutations.filter(isCalendarMutation);
 const count=calendarMutations.length;
 let reply=localizedCopy(locale,`Saved ${count} calendar event${count===1?"":"s"}.`,`已保存 ${count} 项日程。`,`予定を${count}件保存しました。`);
 reply+="\n"+calendarMutations.map(m=>`- ${m.kind==="create_calendar_item"?m.calendarItem.title:m.kind==="update_calendar_item"?m.patch.title??localizedCopy(locale,"Updated event","已更新的日程","更新した予定"):""}`).join("\n");
 const followUp=calendarFollowUp(input.savedItems,message,locale);
 if(followUp)reply+="\n\n"+followUp;
 if(calendarSync.length&&calendarSync.every(s=>s.status==="synced"))reply+=localizedCopy(locale,"\n\nSynced to Google Calendar.","\n已同步到 Google 日历。","\nGoogle カレンダーに同期しました。");
 else if(calendarSync.some(s=>s.status==="failed"||s.status==="missing"))reply+=localizedCopy(locale,"\n\nSaved in Albarque, but Google Calendar sync did not complete. Check sync status before retrying.","\n已保存到 Albarque，但 Google 日历同步未完成。请检查同步状态后再重试。","\nAlbarqueに保存しました。Google カレンダーへの同期は完了していません。再試行する前に同期状況をご確認ください。");
 else if(calendarSync.some(s=>s.status==="not_connected"||s.status==="disabled"))reply+=localizedCopy(locale,"\n\nSaved in Albarque only; Google Calendar is disconnected or event sync is disabled.","\n仅保存到 Albarque；Google 日历未连接或同步已关闭。","\nAlbarqueに保存しました。Google カレンダーが未接続か、予定の同期が無効です。");
 return reply;
}

export function workspaceSaveReply(locale:string|undefined,count:number):string {
 return localizedCopy(locale,`Saved ${count} workspace change${count===1?"":"s"}.`,`已保存 ${count} 项工作区更改。`,`ワークスペースの変更を${count}件保存しました。`);
}
const markdownLabel=(text:string)=>text.replace(/\s+/g," ").trim().replace(/[\\[\]]/g,"\\$&")||"…";
/** One linked line per note the Manager saved this turn. */
export function notesSavedReply(locale:string|undefined,notes:ReadonlyArray<{id:string;title:string}>):string {
 return notes.map(note=>{
  const link=`[${markdownLabel(note.title)}](/knowledge?view=notes&note=${encodeURIComponent(note.id)})`;
  return localizedCopy(locale,`Saved note: ${link}`,`已保存笔记：${link}`,`メモを保存しました：${link}`);
 }).join("\n");
}
/** Edits to existing notes wait for approval; the reply says so and links the suggestion. */
export function noteEditsPendingReply(locale:string|undefined,proposalId:string,titles:readonly string[]):string {
 const names=titles.map(title=>`“${title.replace(/\s+/g," ").trim()}”`).join(", ");
 const link=`/proposals?proposal=${encodeURIComponent(proposalId)}`;
 return localizedCopy(locale,
  `The edit to ${names} has not been made yet. [Review and approve it](${link}).`,
  `对 ${names} 的修改尚未生效。[查看并批准](${link})。`,
  `${names} の編集はまだ反映されていません。[確認して承認する](${link})。`);
}
export function calendarNotSavedReply(locale?:string):string {
 return localizedCopy(locale,"No calendar changes were saved. Please provide the event title, date, and time (or specify all day) so I can complete the request.","尚未保存任何日程更改。请提供活动名称、日期和时间（或指定为全天），以便完成请求。","予定の変更は保存されていません。予定名、日付、時刻（または終日）を教えてください。");
}
export function personNotSavedReply(locale?:string):string {
 return localizedCopy(locale,"No person-card changes were saved. Which person should I update, and what should change?","尚未保存人物卡片更改。请说明要更新哪位人物及哪些信息。","人物カードは変更されていません。どの人物の何を変更しますか？");
}
/** Used when an action request produced no write, send or Proposal; preserves a model clarifying question. */
export function noActionReply(locale:string|undefined,modelReply:string):string {
 const question=/[?？]$/.test(modelReply.trim())&&!/saved|sent|created|updated|I.ll|I will|已保存|已发送|しました/i.test(modelReply)?" "+modelReply:"";
 return localizedCopy(locale,"No changes were saved or sent. I could not complete this action.","尚未保存更改或发送邮件，无法完成此操作。","変更の保存やメール送信は行われていません。この操作を完了できませんでした。")+question;
}

type EmailReceipt={status:string;subject?:string|null;draftId:string};
/** Receipt lines for executed Manager email actions. */
export function emailActionReply(locale:string|undefined,receipts:readonly EmailReceipt[],needsReview:boolean):string {
 const lines=receipts.map(receipt=>{
  const label=receipt.subject||receipt.draftId;
  if(receipt.status==="draft_saved")return localizedCopy(locale,`Saved email draft: ${label}.`,`已保存邮件草稿：${label}。`,`メールの下書きを保存しました：${label}。`);
  if(receipt.status==="sent")return localizedCopy(locale,`Email sent: ${label}.`,`邮件已发送：${label}。`,`メールを送信しました：${label}。`);
  if(receipt.status==="queued")return localizedCopy(locale,`Email queued for sending: ${label}. Sending is not confirmed yet.`,`邮件已加入发送队列：${label}。尚未确认发送完成。`,`メールを送信キューに追加しました：${label}。送信完了は未確認です。`);
  return localizedCopy(locale,"Email sending was not confirmed. Check Sent before retrying.","尚未确认邮件已发送。重试前请检查已发送邮件。","メールの送信を確認できませんでした。再試行前に送信済みを確認してください。");
 });
 let reply=lines.join("\n");
 if(needsReview)reply+="\n"+localizedCopy(locale,"The draft needs your review. It was not sent.","草稿需要您审核，尚未发送。","下書きの確認が必要です。送信していません。");
 return reply;
}
export function emailActionFailedReply(locale?:string):string {
 return localizedCopy(locale,"The email action could not be confirmed. Check Drafts and Sent before trying again; nothing will be sent automatically as a retry.","无法确认邮件操作已完成。请先检查草稿和已发送邮件，再决定是否重试；系统不会自动重发。","メール操作の完了を確認できませんでした。再試行前に下書きと送信済みを確認してください。自動再送は行いません。");
}

export function calendarFollowUp(items:readonly WorkspaceCalendarItem[],message:string,locale?:string) {
 const intentionalAllDay=/\b(?:all|whole)[ -]day\b|全天|終日/i.test(message);
 const missingTime=items.some(item=>item.allDay)&&!intentionalAllDay;
 const missingLocation=items.some(item=>!item.location?.trim());
 if(!missingTime&&!missingLocation)return "";
 const details=missingTime&&missingLocation?localizedCopy(locale,"time or location","时间或地点","時刻や場所"):missingTime?localizedCopy(locale,"time","时间","時刻"):localizedCopy(locale,"location","地点","場所");
 return (missingTime?localizedCopy(locale,"Saved as an all-day placeholder. ","已作为全天占位日程保存。","時刻未定の終日予定として保存しました。 "):"")+localizedCopy(locale,`Have you decided on a ${details}? Tell me whenever you know, and I’ll update ${items.length===1?"this event":"these events"}.`,`${details}确定了吗？确定后告诉我，我会更新已保存的日程。`,`${details}は決まっていますか？決まり次第教えてください。保存した予定を更新します。`);
}

/** Detect current-user action requests for recovery/reporting, never source authorization. */
export function managerActionIntent(message:string):"workspace"|"draft"|"send"|undefined {
 const text=message.trim().toLowerCase();
 if(/^(?:the (?:email|message)|[>"“])/.test(text)||/\b(?:do not|don['’]?t|never|maybe|perhaps|should i|if i)\b/.test(text))return undefined;
 const command=text.replace(/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/,"");
 if(/^(?:send|email)\b/.test(command))return "send";
 if(/^(?:draft|compose|write|save|revise|edit|update|make)\b/.test(command)&&/\b(?:email|mail|draft|reply)\b/.test(command))return "draft";
 if(/^(?:create|add|make|schedule|save|mark|complete|update|change|rename|move|edit)\b/.test(command)&&/\b(?:project|plan|relationship|contact|affiliation|note|folder|calendar|event)\b/.test(command))return "workspace";
 return undefined;
}

type MutationKind = ProposedWorkspaceMutation["kind"];

const workspaceScopes: ReadonlyArray<{
  words: RegExp;
  kinds: readonly MutationKind[];
}> = [
  { words: /\b(?:projects?|plans?)\b/, kinds: ["create_plan", "update_plan"] },
  { words: /\b(?:relationships?|contacts?|people|persons?)\b/, kinds: ["create_contact", "update_contact", "create_affiliation", "update_affiliation"] },
  { words: /\baffiliations?\b/, kinds: ["create_affiliation", "update_affiliation"] },
  { words: /\b(?:notes?|folders?)\b/, kinds: ["create_note", "update_note", "create_folder"] },
  { words: /\bopportunit(?:y|ies)\b/, kinds: ["create_opportunity", "update_opportunity"] },
  { words: /\b(?:calendar|events?)\b/, kinds: ["create_calendar_item", "update_calendar_item"] },
];

/** An instruction targeting one object family does not authorize unrelated suggestions. */
export function workspaceMutationScopeMatches(message: string, kind: MutationKind) {
  const text = message.toLowerCase();
  const scopes = workspaceScopes.filter(scope => scope.words.test(text));
  return !scopes.length || scopes.some(scope => scope.kinds.includes(kind));
}
