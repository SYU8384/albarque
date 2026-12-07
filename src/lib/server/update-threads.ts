import { createHash } from "node:crypto";
import type { ChatMessage } from "@/lib/types";
import { groupUpdateThreads, updatePrimarySources, type UpdateThreadSource } from "@/lib/update-threads";
import { calendarGapSuggestion, calendarCommitmentFingerprint, type CalendarGapMail } from "./calendar-gap-evidence";
import { createSupabaseAdmin } from "./supabase-admin";
import { emailDeliveryKey } from "./email-delivery-identity";
import { messageFromRow } from "./manager-conversations";
import { allRemoved, scheduleRemovals, withRemovals } from "./schedule-removals";
type DB = ReturnType<typeof createSupabaseAdmin>;
// Cache only derived identity, never raw mail. Every reuse is validated against a
// database snapshot; publication/read state is still fetched on every request.
type CachedSource = { revision: string; source: UpdateThreadSource; bytes: number };
const sourceCache = new Map<string, CachedSource>();
let sourceBytes = 0;
const projectionCache = new Map<string, { threads: ReturnType<typeof groupUpdateThreads>; bytes: number }>();
let projectionBytes = 0;
const sourceKey = (userId: string, id: string, zone: string) => JSON.stringify([userId, id, zone]);
function retainSource(key: string, value: { revision: string; source: UpdateThreadSource }) {
  const bytes = Buffer.byteLength(key + JSON.stringify(value.source) + value.revision);
  const previous = sourceCache.get(key);
  if (previous) { sourceBytes -= previous.bytes; sourceCache.delete(key); }
  if (bytes > 2 * 1024 * 1024) return;
  while (sourceCache.size && (sourceCache.size >= 1000 || sourceBytes + bytes > 2 * 1024 * 1024)) {
    const oldest = sourceCache.keys().next().value!;
    sourceBytes -= sourceCache.get(oldest)!.bytes; sourceCache.delete(oldest);
  }
  sourceCache.set(key, { ...value, bytes }); sourceBytes += bytes;
}
function project(messages: ChatMessage[], sources: UpdateThreadSource[], readAt: string, owner: string, conversation: string) {
  const key = createHash("sha256").update(JSON.stringify([owner, conversation, messages, [...sources].sort((a,b)=>a.id.localeCompare(b.id)), readAt])).digest("hex");
  const cached = projectionCache.get(key);
  if (cached) {
    projectionCache.delete(key); projectionCache.set(key, cached);
    return structuredClone(cached.threads);
  }
  const threads = groupUpdateThreads(messages, [...sources].sort((a,b)=>a.id.localeCompare(b.id)), readAt);
  const bytes = Buffer.byteLength(JSON.stringify(threads));
  if (bytes <= 2 * 1024 * 1024) {
    while (projectionCache.size && (projectionCache.size >= 8 || projectionBytes + bytes > 2 * 1024 * 1024)) {
      const oldest = projectionCache.keys().next().value!;
      projectionBytes -= projectionCache.get(oldest)!.bytes; projectionCache.delete(oldest);
    }
    projectionCache.set(key, { threads: structuredClone(threads), bytes }); projectionBytes += bytes;
  }
  return threads;
}

/** Complete, keyset-paginated owner history: grouping never depends on a UI page boundary. */
export async function loadUpdateThreads(userId: string, conversationId: string, db: DB = createSupabaseAdmin()) {
  const messages: ChatMessage[] = [];
  let cursor: { at: string; id: string } | undefined;
  while (true) {
    let query = db.from("manager_conversation_messages").select("id,role,body,metadata,created_at")
      .eq("user_id",userId).eq("conversation_id",conversationId).eq("role","assistant")
      .or("metadata->proactive.not.is.null,metadata->updateFinding.not.is.null,metadata->calendarGap.not.is.null,metadata->recurringTaskMatches.not.is.null");
    if (cursor) query = query.or(`created_at.gt.${cursor.at},and(created_at.eq.${cursor.at},id.gt.${cursor.id})`);
    const {data,error} = await query.order("created_at").order("id").limit(250);
    if (error) throw new Error("Could not load event conversations.");
    messages.push(...(data ?? []).map(messageFromRow));
    if (!data || data.length < 250) break;
    const last = data.at(-1)!;
    if (cursor?.id === last.id) throw new Error("Update conversation cursor did not advance.");
    cursor = { at: last.created_at, id: last.id };
  }
  if (!messages.length) return [];
  const findingIds = [...new Set(messages.flatMap(message => message.updateFinding ? [message.updateFinding.id] : []))];
  for (let offset = 0; offset < findingIds.length; offset += 100) {
    const ids = findingIds.slice(offset, offset + 100);
    const {data, error} = await db.from("manager_update_findings")
      .select("id,dismissed_at,review:assessment->calendarReview,key:assessment->>reviewKey,occurrences:assessment->reviewOccurrences,proposals:assessment->reviewDeletionProposals")
      .eq("user_id", userId).in("id", ids);
    if (error) throw new Error("Could not load calendar review state.");
    const findings = new Map(data?.map(finding => [finding.id, finding]));
    for (const {updateFinding} of messages) {
      if (!updateFinding) continue;
      const finding = findings.get(updateFinding.id);
      if (!finding) continue;
      updateFinding.dismissed = Boolean(finding.dismissed_at);
      if (finding.review === true && typeof finding.key === "string") {
        updateFinding.calendarReview = {
          key: finding.key,
          hasDeletionProposals: Array.isArray(finding.proposals) && finding.proposals.length > 0,
          deletionProposals: !finding.dismissed_at && Array.isArray(finding.proposals)
            ? finding.proposals as unknown as NonNullable<typeof updateFinding.calendarReview>["deletionProposals"]
            : undefined,
          occurrences: Array.isArray(finding.occurrences)
            ? finding.occurrences as unknown as NonNullable<typeof updateFinding.calendarReview>["occurrences"]
            : undefined,
        };
      }
    }
  }
  // A removal is recorded per date; once every proposed date is gone the review is resolved,
  // including reviews whose removals finished before resolution was saved on the finding.
  const reviews = messages.flatMap(({updateFinding}) => updateFinding?.calendarReview?.deletionProposals?.length ? [updateFinding] : []);
  if (reviews.length) {
    const removals = await scheduleRemovals(userId, reviews.flatMap(finding => finding.calendarReview!.deletionProposals!.map(item => item.occurrence.id)), db);
    for (const finding of reviews) {
      const review = finding.calendarReview!, proposals = review.deletionProposals!;
      if (allRemoved(proposals, removals)) { finding.dismissed = true; review.deletionProposals = undefined; }
      else review.deletionProposals = withRemovals(proposals, removals);
    }
  }
  const {data: settings,error: settingsError} = await db.from("manager_proactive_settings").select("read_at,time_zone")
    .eq("user_id",userId).eq("conversation_id",conversationId).maybeSingle();
  if (settingsError) throw new Error("Could not load event read state.");
  const sources: UpdateThreadSource[] = [];
  const ids = [...new Set(messages.flatMap(updatePrimarySources))];
  const zone = settings?.time_zone ?? "UTC";
  for (let offset=0; offset<ids.length; offset+=100) {
    const batch = ids.slice(offset,offset+100);
    // Snapshot references also survive concurrent requests evicting the bounded LRU.
    const known = new Map(batch.flatMap(id => {
      const value = sourceCache.get(sourceKey(userId,id,zone));
      return value ? [[id,value] as const] : [];
    }));
    const {data,error} = await db.rpc("om_update_thread_sources", {
      p_user:userId,p_ids:batch,p_known:Object.fromEntries([...known].map(([id,value])=>[id,value.revision])),
    });
    if (error || !Array.isArray(data)) throw new Error("Could not load event source identity.");
    for (const item of data) {
      const cached = known.get(item.id);
      if (!item.source) {
        if (!cached || cached.revision !== item.revision) throw new Error("Could not validate event source identity.");
        sources.push(cached.source);
        retainSource(sourceKey(userId,item.id,zone),cached);
        continue;
      }
      const row = item.source;
      const mail = row as unknown as CalendarGapMail;
      // Only a fingerprint-checked extraction is used. Never parse a generated summary as identity.
      const evidence = row.triage_decision_evidence as {calendarCommitmentFingerprint?:string}|null;
      const event = evidence?.calendarCommitmentFingerprint === calendarCommitmentFingerprint(mail)
        ? calendarGapSuggestion(mail,settings?.time_zone ?? "UTC",Date.now(),{includePast:true}) : undefined;
      const source: UpdateThreadSource = {id:row.id, deliveryKey:emailDeliveryKey({...row,user_id:userId}), sender:(row.sender.match(/<([^>]+)>/)?.[1] ?? row.sender).trim().toLowerCase(), account:JSON.stringify([row.provider,row.account_id ?? "legacy"]),
        thread:row.gmail_thread_id ?? row.references_header?.[0] ?? row.in_reply_to ?? row.message_id ?? row.id, event};
      sources.push(source);
      retainSource(sourceKey(userId,row.id,zone),{revision:item.revision,source});
    }
  }
  return project(messages,sources,settings?.read_at ?? "1970-01-01",userId,conversationId);
}

export async function markUpdateThreadRead(userId: string, conversationId: string, messageId: string, db: DB) {
  const threads = await loadUpdateThreads(userId,conversationId,db);
  const thread = threads.find(thread => thread.memberIds.includes(messageId));
  if (!thread) throw new Error("Update conversation not found.");
  // Mark only versions the user opened. A concurrent later publication stays unread.
  const selectedIndex = thread.memberIds.indexOf(messageId);
  const next = thread.messages.find(message => thread.memberIds.indexOf(message.id) > selectedIndex);
  const through = next ? thread.memberIds.indexOf(next.id) - 1 : thread.memberIds.length - 1;
  const {error} = await db.rpc("om_read_update_messages",{p_user:userId,p_conversation:conversationId,p_ids:thread.memberIds.slice(0,through+1)});
  if (error) throw new Error("Could not mark event conversation read.");
}

export async function readUpdateThreadHistory(userId: string, conversationId: string, cursor?: {at:string;id:string}, db: DB = createSupabaseAdmin()) {
  const threads = await loadUpdateThreads(userId,conversationId,db);
  const cards = threads.map(thread => thread.card).filter(message => !cursor ||
    (message.createdAt ?? "") < cursor.at || message.createdAt === cursor.at && message.id < cursor.id);
  const page = cards.slice(0,50), last = page.at(-1);
  return { conversationId, messages: page, nextCursor: cards.length > 50 && last ? `${last.createdAt}|${last.id}` : null };
}
