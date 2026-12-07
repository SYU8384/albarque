import { createHash, randomUUID } from "node:crypto";
import { createSupabaseAdmin } from "./supabase-admin";
import { getGmailAccessToken } from "./gmail-inbound";
import { gmailSenderWithName } from "./gmail-sender";
import { extractEmailAddress } from "./email-routing";

const RECOVERY_BATCH_SIZE = 50;

export class GmailSenderRecoveryRateLimitError extends Error {
  constructor(readonly retryAfterMs = 60_000) { super("Gmail sender recovery is rate limited."); }
}

export class GmailSenderRecoveryBusyError extends Error {
  readonly retryAfterMs = 30_000;
  constructor() { super("Gmail sync is using this mailbox."); }
}

type Row = { id:string; user_id:string; sender:string; gmail_message_id:string|null; normalized_from_email:string|null; message_id?:string; [key:string]:unknown };
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return "{" + Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${stable(item)}`).join(",") + "}";
  return JSON.stringify(value);
}
export function protectedSenderDigest(row: Record<string,unknown>) {
  const protectedFields = Object.fromEntries(Object.entries(row).filter(([key])=>key!=="sender"));
  return createHash("sha256").update(stable(protectedFields)).digest("hex");
}
export function recoveredSender(row: Pick<Row,"sender"|"gmail_message_id"|"normalized_from_email"|"message_id">, source: {id:string;payload?:{headers?:Array<{name?:string|null;value?:string|null}>}}) {
  const address = extractEmailAddress(row.sender);
  if (row.gmail_message_id) {
    if (source.id !== row.gmail_message_id) return null;
  } else {
    const originalId = row.message_id?.trim().replace(/^<|>$/g, "");
    const sourceId = source.payload?.headers?.find(header=>header.name?.toLowerCase()==="message-id")?.value?.trim().replace(/^<|>$/g, "");
    if (!source.id || !originalId || originalId !== sourceId) return null;
  }
  if (row.sender.trim() !== address && row.sender.trim() !== `<${address}>`) return null;
  if (row.normalized_from_email && row.normalized_from_email.toLowerCase() !== address.toLowerCase()) return null;
  const header = source.payload?.headers?.find(h=>h.name?.toLowerCase()==="from")?.value;
  const sender = gmailSenderWithName(header ?? undefined, address);
  return sender === address ? null : sender;
}

export async function recoverGmailSenderNames(userId: string, options: {cursor?:string;cutoff?:string} = {}) {
  const db=createSupabaseAdmin();
  const leaseToken=randomUUID();
  const {data:claimed,error}=await db.rpc("om_claim_gmail_sync",{p_user_id:userId,p_lease_token:leaseToken,p_lease_seconds:75});
  if (error) throw new Error("Could not reserve Gmail capacity for sender recovery.");
  if (claimed!==true) throw new GmailSenderRecoveryBusyError();
  try {
    return await recoverGmailSenderNamesBatch(userId,options);
  } finally {
    const {error:releaseError}=await db.rpc("om_release_gmail_sync",{p_user_id:userId,p_lease_token:leaseToken});
    if (releaseError) console.error("[gmail-sender-recovery] sync lease release failed; the bounded lease will expire.");
  }
}

async function recoverGmailSenderNamesBatch(userId: string, options: {cursor?:string;cutoff?:string}) {
  const db = createSupabaseAdmin();
  const cutoff = options.cutoff ?? new Date().toISOString();
  const {data:connector,error:connectorError} = await db.from("email_connectors").select("*").eq("user_id",userId).eq("provider","gmail").maybeSingle();
  if (connectorError || !connector || connector.auth_method !== "oauth" || connector.status !== "configured") throw new Error("Reconnect Gmail before recovering sender names.");
  let query = db.from("email_messages").select("*").eq("user_id",userId).eq("provider","gmail").lte("received_at",cutoff).order("id").limit(RECOVERY_BATCH_SIZE);
  if (options.cursor) query = query.gt("id",options.cursor);
  const {data,error} = await query;
  if (error) throw new Error("Could not read Gmail messages for recovery.");
  const rows = (data ?? []) as Row[];
  const stats = {scanned:rows.length,updated:0,alreadyNamed:0,noName:0,unavailable:0,conflicts:0};
  const changes: Array<{id:string;gmailId:string|null;sourceGmailId:string;originalMessageId?:string;before:string;after:string;protectedDigest:string}> = [];
  let token = rows.length ? await getGmailAccessToken(userId,connector) : "";
  let refreshing: Promise<string> | undefined;
  let next = 0;
  let failure: unknown;
  const deadline = Date.now()+35_000;
  async function readMetadata(path: string) {
    for (let attempt=0;attempt<3;attempt++) {
      if (Date.now()>deadline) throw new Error("Gmail recovery timed out. Resume to retry this batch.");
      // Gmail's current quota: messages.get costs 20 units; messages.list costs 5.
      // Four workers at 20 units/second each leave capacity below 6,000/user/minute.
      // https://developers.google.com/workspace/gmail/api/reference/quota
      const quotaUnits=path.startsWith("messages?") ? 5 : 20;
      await new Promise(resolve=>setTimeout(resolve,quotaUnits*50));
      const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`,{headers:{authorization:`Bearer ${token}`},signal:AbortSignal.timeout(10_000)});
      if (response.status===401 && attempt===0) {refreshing ??= getGmailAccessToken(userId,connector!,{forceRefresh:true});token=await refreshing;continue;}
      if (response.status===404) return null;
      const payload = await response.json().catch(()=>null);
      const reasons: string[] = payload?.error?.errors?.flatMap((detail: {reason?:unknown})=>typeof detail.reason === "string" ? [detail.reason] : []) ?? [];
      const rateLimited = response.status===429 || reasons.some(reason=>["rateLimitExceeded","userRateLimitExceeded","dailyLimitExceeded","quotaExceeded"].includes(reason));
      if ((rateLimited || response.status>=500) && attempt<2) {
        const delay = Math.max(1000*2**attempt,Number(response.headers.get("retry-after"))*1000 || 0);
        if (delay>5000) throw new GmailSenderRecoveryRateLimitError(delay);
        await new Promise(resolve=>setTimeout(resolve,delay));continue;
      }
      if (rateLimited) throw new GmailSenderRecoveryRateLimitError();
      if (!response.ok) throw new Error(response.status===403 ? `Gmail denied metadata access (${reasons.filter(reason=>/^[a-zA-Z]+$/.test(reason)).join(",") || "unknown reason"}).` : `Gmail metadata is unavailable (HTTP ${response.status}). Resume recovery shortly.`);
      if (!payload) throw new Error("Gmail metadata response was incomplete. Resume recovery shortly.");
      return payload;
    }
    throw new Error("Gmail metadata is unavailable. Resume recovery shortly.");
  }
  await Promise.all(Array.from({length:4},async()=>{
    while (!failure && next < rows.length) {
      const row = rows[next++];
      try {
        const address = extractEmailAddress(row.sender);
        if (row.sender.trim() !== address && row.sender.trim() !== `<${address}>`) {stats.alreadyNamed++;continue;}
        let gmailId = row.gmail_message_id;
        if (!gmailId) {
          const originalId = row.message_id?.trim().replace(/^<|>$/g, "");
          // Restrict this search to one literal RFC Message-ID token.
          if (!originalId || !/^[^<>\s"(){}:@]+@[^<>\s"(){}:@]+$/.test(originalId)) {stats.unavailable++;continue;}
          const matches = await readMetadata(`messages?maxResults=2&includeSpamTrash=true&q=${encodeURIComponent(`in:anywhere rfc822msgid:${originalId}`)}`);
          if (!matches?.messages?.length) {stats.unavailable++;continue;}
          if (matches.messages.length!==1) {stats.conflicts++;continue;}
          gmailId=matches.messages[0].id;
        }
        const source = await readMetadata(`messages/${encodeURIComponent(gmailId!)}?format=metadata&metadataHeaders=From&metadataHeaders=Message-ID`);
        if (!source) {stats.unavailable++;continue;}
        if (source.id !== gmailId) {stats.conflicts++;continue;}
        const after = recoveredSender(row,source);
        if (after) changes.push({id:row.id,gmailId:row.gmail_message_id,sourceGmailId:gmailId!,originalMessageId:row.message_id,before:row.sender,after,protectedDigest:protectedSenderDigest(row)});
        else stats.noName++;
      } catch (error) {failure=error;}
    }
  }));
  // Fetch the complete batch before any writes. A provider failure leaves this batch retryable.
  if (failure) throw failure;
  let auditId: string | undefined;
  if (changes.length) {
    const {data:audit,error:auditError} = await db.from("audit_events").insert({user_id:userId,actor:"user",action:"gmail_sender_recovery",target_table:"email_messages",metadata:{status:"prepared",cutoff,cursor:options.cursor ?? null,changes}}).select("id").single();
    if (auditError || !audit) throw new Error("Could not save the sender recovery receipt.");
    auditId=audit.id;
    let nextChange = 0;
    let writeFailure: unknown;
    await Promise.all(Array.from({length:4},async()=>{
      while (!writeFailure && nextChange < changes.length) {
        const change=changes[nextChange++];
        try {
          let update = db.from("email_messages").update({sender:change.after}).eq("user_id",userId).eq("id",change.id).eq("sender",change.before);
          if (change.originalMessageId) update=update.eq("message_id",change.originalMessageId);
          update = change.gmailId ? update.eq("gmail_message_id",change.gmailId) : update.is("gmail_message_id",null);
          const {data:updated,error:updateError} = await update.select("*");
          if (updateError) throw new Error("Could not update a sender name. Resume to retry safely.");
          if (updated?.length!==1) {stats.conflicts++;continue;}
          stats.updated++;
          // Detect concurrent changes without ever overwriting them.
          if (protectedSenderDigest(updated[0])!==change.protectedDigest) stats.conflicts++;
        } catch (error) {writeFailure=error;}
      }
    }));
    if (writeFailure) throw writeFailure;
    const {error:receiptError} = await db.from("audit_events").update({metadata:{status:"completed",cutoff,cursor:options.cursor ?? null,changes,stats}}).eq("user_id",userId).eq("id",auditId);
    if (receiptError) throw new Error("Names were recovered, but the receipt could not be finalized. Resume safely.");
  }
  return {...stats,cutoff,nextCursor:rows.at(-1)?.id ?? options.cursor ?? null,done:rows.length<RECOVERY_BATCH_SIZE,auditId};
}
