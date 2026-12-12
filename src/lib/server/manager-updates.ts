import { isAppLocale } from "@/lib/preferences";
import { updatesRecovery } from "@/lib/updates-recovery";
import { enrichUpdateLinks } from "./updates-related-links";
import type { UpdateLinkSource } from "./updates-link-candidates";
import { defaultUpdatesPreferences, parseUpdatesPreferences, updatesMode, updatesOutputLanguage } from "@/lib/updates-policy";
import { detectEmailLanguage } from "@/lib/email-language";
import { prepareUpdatesAssessment } from "./updates-assessment";
export { proactivePrompt } from "./updates-assessment";
import { updatesAssessmentErrorCodes, updatesAssessmentKey, updatesFailure, updatesPublicationErrorCodes } from "@/lib/updates-compat";
import { retrieveEmailEvidence,evidencePacketCurrent,evidenceChatContext,type EmailEvidencePacket } from "./email-evidence";
import { canAutomateEmail, emailAccountPolicy } from "./email-account-policy";
import { appendEmailDraftSignature } from "@/lib/email-drafting-preferences";
import type { EmailDraftSignature } from "@/lib/types";
import { loadReviewAttachments } from "./sent-review-attachments";
import { loadUpdatesCalendarContext } from "./updates-calendar-context";
import { boundSentReviewInput, type SentReviewAssessment } from "@/lib/sent-review-policy";
import { resolveAgentInvocation } from "./agent-invocation";
import { proactiveBody, proactiveExclusion, proactiveText, selectProactiveContext, type ProactiveSource } from "@/lib/proactive-email-policy";
import { proactiveUpdatesAssessmentJsonSchema } from "./workflow-json-schemas";
import type { ChatMessage, EmailChatContext } from "@/lib/types";
import { selectEmailSummaryConnectors } from "./email-chat-context";
import { createSupabaseAdmin } from "./supabase-admin";
import { getManagerConversation, getOwnedManagerMessage, requireActiveManagerConversation } from "./manager-conversations";
import { processJobQueue } from "./job-queue";
import { ensureOpenClawUserBinding } from "./openclaw-bindings";
import { getWorkspaceForUser } from "./workspace-store";
import { recordAgentUsageEvent } from "./agent-usage";
import { canRunAiJob, requireAiJobAdmission } from "./ai-capabilities";
import { automatedNoticeUpdateGate } from "@/lib/email-sender-kind";
import { senderReadsWithAi } from "./email-sender-ai";
import { hydrateEmailLabelsForMessages } from "./email-triage-label-store";

type DB = ReturnType<typeof createSupabaseAdmin>;
type ProactiveJob = { created_at?: string; id: string; user_id: string; message_id: string; source_version: string; thread_key: string; catchup: boolean; lease_token: string; attempts: number; lease_expires_at?: string };
type Settings = { conversation_id: string; paused: boolean; read_at: string; muted_senders: string[]; time_zone: string; locale: string; watch_after: string; activated_at: string; catchup_count: number; connected_preferences?: unknown };
export type UpdatesHealth = { state: "watching" | "off" | "connection_required" | "paused" | "error" | "unknown"; pausedAt?: string; reason?: "publication_failed" | "assessment_failed"; failedEventId?: string; detail?: string };
export type UpdatesState = { conversationId: string; paused: boolean; readAt: string; unread: number; dismissedEventIds: string[]; available: boolean; health?: UpdatesHealth };
async function updatesHealth(userId: string, paused: boolean, connected: boolean, db: DB): Promise<UpdatesHealth> {
  if (paused) return { state: "off" };
  if (!connected) return { state: "connection_required" };
  try {
    const workflow = await checked(db.from("llm_automatic_workflows").select("paused_at")
      .eq("user_id", userId).eq("workflow", "chat:email_summary").maybeSingle()) as { paused_at: string | null } | null;
    if (workflow?.paused_at) return { state: "paused", pausedAt: workflow.paused_at };
    const failureQuery = (codes: string[] | null) => checked<Array<{ id: string; last_error: string }>>(
      db.rpc("om_updates_publication_failures", { p_user: userId, p_codes: codes, p_multi: process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" }),
    );
    // Null includes legacy and unknown terminal assessment errors.
    const [publication, assessment] = await Promise.allSettled([
      failureQuery(updatesPublicationErrorCodes),
      failureQuery(null),
    ]);
    if (publication.status === "rejected") return { state: "unknown" };
    const failed = publication.value;
    if(failed?.length)return {state:"error",reason:"publication_failed",failedEventId:String(failed[0].id),detail:updatesFailure(String(failed[0].last_error)).message};
    if (assessment.status === "rejected") return { state: "unknown" };
    const unassessed = assessment.value;
    if(unassessed?.length)return {state:"error",reason:"assessment_failed",failedEventId:String(unassessed[0].id),detail:updatesFailure(String(unassessed[0].last_error)).message};
    if(updatesMode()==="on") {
      const {connectedAssessmentFailure}=await import("./connected-updates");
      const connectedFailure=await connectedAssessmentFailure(userId,db);
      if(connectedFailure)return {state:"error",reason:"assessment_failed",failedEventId:connectedFailure.id,detail:updatesFailure(connectedFailure.last_error).message};
    }
    const recent = await checked(db.from("manager_proactive_events").select("status,last_error")
      .eq("user_id", userId).order("created_at", { ascending: false }).limit(1));
    return { state: recent?.[0]?.status !== "succeeded" && (recent?.[0]?.last_error || recent?.[0]?.status === "dead_lettered") ? "error" : "watching" };
  } catch { return { state: "unknown" }; }
}
async function checked<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}
async function settings(userId: string, db: DB) {
  return await checked(db.from("manager_proactive_settings").select("*").eq("user_id", userId).single()) as Settings;
}
export async function available(userId: string, db: DB = createSupabaseAdmin()) {
  if (updatesMode() !== "off") {
    const { connectedSettings } = await import("./connected-updates");
    const prefs = (await connectedSettings(userId, db)).connected_preferences;
    for (const [type, table] of [["task","workspace_tasks"],["plan","workspace_plans"],["note","notes"],["memory","canonical_memory_entries"],["calendar","workspace_calendar_items"]] as const) {
      if (!prefs.sources.includes(type)) continue;
      const rows = await checked(db.from(table).select("id").eq("user_id",userId).limit(1));
      if (rows?.length) return true;
    }
    if (prefs.sources.includes("calendar")) {
      const calendars = await checked(db.from("calendar_connectors").select("id").eq("user_id",userId).eq("status","configured").limit(1));
      if (calendars?.length) return true;
    }
    if (!prefs.sources.includes("email")) return false;
  }


  const [connectors, permissions] = await Promise.all([
    checked(db.from("email_connectors").select("provider,status").eq("user_id", userId).eq("status", "configured")),
    checked(db.from("connectors").select("kind,enabled_permissions").eq("user_id", userId)),
  ]);
  return selectEmailSummaryConnectors((connectors ?? []) as unknown as Array<{ provider: "gmail" | "outlook"; status: string }>, (permissions ?? []) as unknown as Array<{ kind: string; enabled_permissions: unknown }>).length > 0;
}
async function countUnreadUpdates(userId: string, feed: Pick<Settings, "conversation_id" | "read_at">, db: DB) {
  const { count, error } = await db.from("manager_conversation_messages")
    .select("id", { count: "exact", head: true }).eq("user_id", userId)
    .eq("conversation_id", feed.conversation_id).eq("role", "assistant").gt("created_at", feed.read_at)
    .is("metadata->>updateReadAt", null);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

type UpdatesFeed = Pick<Settings, "conversation_id" | "read_at" | "time_zone" | "locale" | "paused">;

export async function getUpdatesFeed(userId: string, db: DB = createSupabaseAdmin()): Promise<UpdatesFeed> {
  const readFeed = () => checked<UpdatesFeed>(db.from("manager_proactive_settings")
    .select("conversation_id,read_at,time_zone,locale,paused").eq("user_id", userId).maybeSingle());
  const existing = await readFeed();
  if (existing) return existing;
  await checked(db.rpc("om_ensure_proactive", { p_user_id: userId }));
  const initialized = await readFeed();
  if (!initialized) throw new Error("Could not initialize Updates.");
  return initialized;
}

export async function getUpdatesUnread(userId: string, db: DB = createSupabaseAdmin(), timeZone?: string, locale?: string) {
  const feed = await getUpdatesFeed(userId, db);
  const language = isAppLocale(locale) ? locale : feed.locale;
  const syncLocale = timeZone && (feed.time_zone !== timeZone || feed.locale !== language)
    ? checked(db.from("manager_proactive_settings").update({ time_zone: timeZone, locale: language }).eq("user_id", userId))
    : null;
  const [unread] = await Promise.all([countUnreadUpdates(userId, feed, db), syncLocale]);
  return { unread };
}

export async function getUpdatesState(userId: string, db: DB = createSupabaseAdmin(), timeZone?: string, locale?: string): Promise<UpdatesState> {
  const s = await getUpdatesFeed(userId, db);
  const language = isAppLocale(locale) ? locale : s.locale;
  if (timeZone && (s.time_zone !== timeZone || s.locale !== language)) {
    await checked(db.from("manager_proactive_settings").update({ time_zone: timeZone, locale: language }).eq("user_id", userId));
  }
  // These owner-scoped reads depend only on ensured settings, not on each other.
  const monitoring = available(userId, db).then(async connected => ({
    available: connected,
    health: await updatesHealth(userId, s.paused, connected, db),
  }));
  const [eventRows, unread, status] = await Promise.all([
    checked(db.from("manager_proactive_events").select("id,dismissed_at,delivered_message_id").eq("user_id", userId).not("delivered_message_id", "is", null)),
    countUnreadUpdates(userId, s, db),
    monitoring,
  ]);
  const events = eventRows ?? [];
  return { conversationId: s.conversation_id, paused: s.paused, readAt: s.read_at, unread, dismissedEventIds: events.filter(e => e.dismissed_at).map(e => String(e.id)), ...status };
}
export async function patchUpdates(userId: string, action: string, eventId?: string, messageId?: string, db: DB = createSupabaseAdmin()) {
  if (action === "read" && messageId) {
    const { markUpdateThreadRead } = await import("./update-threads");
    const s = await settings(userId, db);
    await markUpdateThreadRead(userId, s.conversation_id, messageId, db);
    return getUpdatesState(userId, db);
  }
  await checked(db.rpc("om_patch_proactive", { p_user_id: userId, p_action: action, p_event_id: eventId ?? null, p_message_id: messageId ?? null }));
  return getUpdatesState(userId, db);
}

async function sourcesForJob(job: Pick<ProactiveJob, "user_id" | "message_id">, db: DB, bodyLimit = 4000) {
  const source = await checked(db.from("email_messages").select("id,sender,subject,text_body,html_body,received_at,processed_at,recipients,cc,direction,gmail_thread_id,in_reply_to,message_id,references_header,gmail_labels").eq("user_id", job.user_id).eq("id", job.message_id).maybeSingle()) as ProactiveSource | null;
  if (!source) return [];
  const thread = source.gmail_thread_id ? await checked(db.from("email_messages").select("id,sender,subject,text_body,html_body,received_at,processed_at,recipients,cc,direction,gmail_thread_id,in_reply_to,message_id,references_header,gmail_labels").eq("user_id", job.user_id).eq("gmail_thread_id", source.gmail_thread_id).order("received_at", { ascending: false }).limit(6)) as ProactiveSource[] : [];
  const parent = !source.gmail_thread_id && source.in_reply_to ? await checked(db.from("email_messages").select("id,sender,subject,text_body,html_body,received_at,processed_at,recipients,cc,direction,gmail_thread_id,in_reply_to,message_id,references_header,gmail_labels").eq("user_id", job.user_id).eq("message_id", source.in_reply_to).limit(1)) as ProactiveSource[] : [];
  const children = !source.gmail_thread_id && source.message_id ? await checked(db.from("email_messages").select("id,sender,subject,text_body,html_body,received_at,processed_at,recipients,cc,direction,gmail_thread_id,in_reply_to,message_id,references_header,gmail_labels").eq("user_id", job.user_id).eq("in_reply_to", source.message_id).order("received_at", { ascending: false }).limit(4)) as ProactiveSource[] : [];
  return [source, ...(thread ?? []), ...(parent ?? []), ...(children ?? [])].filter((s, i, all) => all.findIndex(x => x.id === s.id) === i).map(s => ({ ...s, subject: s.subject.slice(0, 300), sender: s.sender.slice(0, 200), recipients: s.recipients?.slice(0, 20), cc: s.cc?.slice(0, 20), text_body: proactiveText(s).slice(0, bodyLimit), html_body: null }));
}

async function automatedNoticeGateFor(job: ProactiveJob, messageId: string, db: DB) {
  const row = await checked<Parameters<typeof automatedNoticeUpdateGate>[0]>(db.from("email_messages")
    .select("sender,normalized_from_email,list_id,list_unsubscribe,bulk_indicators,gmail_labels,verification_matched,triage_disposition,triage_flags,triage_queue,triage_source,triage_priority,triage_due_at,triage_decision_evidence")
    .eq("user_id", job.user_id).eq("id", messageId).maybeSingle());
  if (!row) return "allow" as const;
  const labels = (await hydrateEmailLabelsForMessages(job.user_id, [messageId], db)).get(messageId) ?? [];
  const admitted = job.created_at ? Date.parse(job.created_at) : NaN;
  const readsWithAi = await senderReadsWithAi(job.user_id, row, db);
  return automatedNoticeUpdateGate({ ...row, sender_reads_with_ai: readsWithAi }, labels.map(label => label.slug), Number.isFinite(admitted) ? Date.now() - admitted : Number.POSITIVE_INFINITY);
}

async function assessJob(job: ProactiveJob, db: DB) {
  if (!await canAutomateEmail(job.user_id, job.message_id, db, job.created_at)) {
    await checked(db.rpc("om_finish_proactive", { p_id: job.id, p_token: job.lease_token, p_assessment: { decision: "skip", reason: "account_policy" }, p_body: null, p_metadata: {} }));
    return { outcome: "skipped" };
  }
  const accountPolicy = await emailAccountPolicy(job.user_id, job.message_id, db);

  const s = await settings(job.user_id, db);
  let sources: ProactiveSource[] = await sourcesForJob(job, db);
  if (sources[0]?.direction === "outgoing") sources = await sourcesForJob(job, db, 4000);
  const eligibleSources = await Promise.all(sources.map(async source => await canAutomateEmail(job.user_id, source.id, db) ? source : null));
  sources = eligibleSources.filter((source): source is ProactiveSource => source !== null);
  if (sources[0] && proactiveExclusion(sources[0]) === "mailbox_ineligible") {
    await checked(db.rpc("om_finish_proactive", { p_id: job.id, p_token: job.lease_token, p_assessment: { decision: "skip", reason: "mailbox_ineligible" }, p_body: null, p_metadata: {} }));
    return { outcome: "skipped" };
  }
  // Company and system notices are not Update candidates unless triage finds a deadline with a
  // consequence (or a dated booking). Waiting for triage reschedules without spending an attempt.
  if (sources[0] && sources[0].direction !== "outgoing") {
    const gate = await automatedNoticeGateFor(job, sources[0].id, db);
    if (gate === "defer") {
      await checked(db.from("manager_proactive_events").update({ status: "pending", attempts: Math.max(0, job.attempts - 1), lease_token: null, lease_expires_at: null,
        run_after: new Date(Date.now() + 2 * 60000).toISOString() }).eq("id", job.id).eq("user_id", job.user_id).eq("lease_token", job.lease_token));
      return { outcome: "deferred" };
    }
    if (gate === "skip") {
      await checked(db.rpc("om_finish_proactive", { p_id: job.id, p_token: job.lease_token, p_assessment: { decision: "skip", reason: "automated_notice" }, p_body: null, p_metadata: {} }));
      return { outcome: "skipped" };
    }
  }
  let evidencePacket:EmailEvidencePacket|undefined;
  let coverage: Array<{filename: string;status: string;truncated?: boolean}> | undefined;
  let assessment: SentReviewAssessment = { decision: "skip", reason: "ineligible" };
  const source = sources[0];
  const sentReview = source?.direction === "outgoing";
  if (!sentReview && source && updatesMode() === "on") {
    await (await import("./connected-updates")).queueConnectedUpdate(job.user_id,"email",source.id,db,source.subject+" "+proactiveText(source));
    await checked(db.rpc("om_finish_proactive", { p_id: job.id, p_token: job.lease_token, p_assessment: { decision: "skip", reason: "connected_updates" }, p_body: null, p_metadata: {} }));
    return { outcome: "delegated" };
  }
  const excluded = source && !sentReview && proactiveExclusion(source);
  const expiredCatchup = job.catchup && (s.catchup_count >= 3 || s.watch_after !== s.activated_at);
  // Admission is checked after the cheap exclusions, so a paused or muted source still finishes as skipped.
  // A missing runtime throws a deferrable error instead of finishing the job as ineligible.
  if (source && !s.paused && !expiredCatchup && !s.muted_senders.includes((source.sender.match(/<([^>]+)>/)?.[1] ?? source.sender).trim().toLowerCase()) && !excluded && await requireAiJobAdmission(job.user_id, job.created_at, db, "chat") && await available(job.user_id, db)) {
    if (!sentReview) {
      const workspace=await getWorkspaceForUser(job.user_id);
      evidencePacket=await retrieveEmailEvidence(job.user_id,{query:`${source.subject} ${proactiveText(source).slice(0,3000)}`,seedIds:[source.id],automatic:true,workspace},db);
      sources=evidencePacket.sources;
      if(!sources.some(s=>s.id===source.id)) throw new Error("UPDATES_TRIGGER_UNAVAILABLE");
      // A deadline revisit is a new temporal context, not a new unchanged-mailbox inference attempt.
      const due=await checked<{deadline_reassessed_at:string|null}>(db.from("manager_proactive_situations").select("deadline_reassessed_at").eq("user_id",job.user_id).eq("latest_event_id",job.id).maybeSingle());
      if(due?.deadline_reassessed_at) evidencePacket.fingerprint+=`:deadline:${due.deadline_reassessed_at}`;
    }
    if (sources.some(other => other.id !== source.id && other.direction!=="outgoing" && other.received_at > source.received_at && ((source.gmail_thread_id && other.gmail_thread_id===source.gmail_thread_id) || (source.message_id && other.in_reply_to===source.message_id)))) {
      assessment = { decision: "skip", reason: "superseded_source" };
    } else {
      const recent = await checked(db.from("manager_proactive_events").select("id,assessment,dismissed_at").eq("user_id", job.user_id).not("delivered_message_id", "is", null).order("created_at", { ascending: false }).limit(8));
      // Source evidence can include an old notice long after unrelated cards
      // have displaced it from the recent feed. Publication is separate proof.
      const related = await checked(db.from("manager_proactive_events").select("id,assessment,dismissed_at").eq("user_id", job.user_id).in("message_id", sources.map(source => source.id)).not("delivered_message_id", "is", null).order("created_at", { ascending: false }).limit(24));
      const previous = [...(related ?? []), ...(recent ?? [])].filter((row, index, all) => !row.id || all.findIndex(other => other.id === row.id) === index);
      const tasks = await checked(db.from("workspace_tasks").select("title,status").eq("user_id", job.user_id).in("source_email_message_id", sources.map(v => v.id)).limit(10));
      const workspace = await getWorkspaceForUser(job.user_id);
      const binding = await ensureOpenClawUserBinding(job.user_id);
      const identities = await checked(db.from("email_connectors").select("from_email").eq("user_id", job.user_id).eq("status", "configured"));
      const context = selectProactiveContext(workspace.canonicalMemoryEntries ?? [], sources);
      const calendarReview = !sentReview &&
        (parseUpdatesPreferences(s.connected_preferences) ?? defaultUpdatesPreferences).sources.includes("calendar")
        ? await loadUpdatesCalendarContext(job.user_id, workspace.calendarItems ?? [], Date.now(), {
          subject: source.subject, text: proactiveText(source), receivedAt: source.received_at, timeZone: s.time_zone,
        }) : undefined;
      const preferences = parseUpdatesPreferences(s.connected_preferences) ?? defaultUpdatesPreferences;
      const productLanguage = workspace.localePreference === "auto" || !workspace.localePreference ? s.locale ?? "en" : workspace.localePreference;
      const sourceLanguages = preferences.languageMode === "source" ? [
        detectEmailLanguage({ subject: source.subject, text: proactiveText(source) }, productLanguage),
      ] : [];
      const locale = updatesOutputLanguage(preferences, productLanguage, sourceLanguages);
      const attachments = sentReview ? await loadReviewAttachments(job.user_id, source.id, db) : [];
      const reviewInput = sentReview ? boundSentReviewInput(sources, attachments, previous, { now: new Date().toISOString(), locale, timeZone: s.time_zone }) : undefined;
      if (reviewInput) { sources = reviewInput.sources; coverage = reviewInput.attachments.map(({filename,status,truncated}) => ({filename,status,truncated})); }
      const prepared = prepareUpdatesAssessment({
        trigger: job,
        evidencePacket,
        sources,
        context,
        calendarReview,
        reviewInput,
        previousHighlights: previous.map(({ dismissed_at, assessment }) => {
          const finding = assessment as Record<string, unknown> | null;
          return { dismissed_at, assessment: finding && { decision: finding.decision, developmentKey: finding.developmentKey, summary: finding.summary } };
        }),
        tasks,
        identities,
        locale,
        timeZone: s.time_zone,
        voicePreset: workspace.bootstrapAnswers?.voicePreset,
        voiceInstructions: workspace.bootstrapAnswers?.voiceInstructions,
      });
      sources = prepared.sources;
      if (!await canAutomateEmail(job.user_id, job.message_id, db, job.created_at)) throw new Error("Account policy changed.");
      const invocation = await resolveAgentInvocation(job.user_id, { workspace, binding });
      const answer = await invocation.run({ mode: "chat", ...(isAppLocale(locale) ? { locale } : {}), userMessage: "Assess this personal email development.", conversationId: `assessment-${job.id}-${job.attempts}-${job.lease_token}` }, {
        beforeInference:async()=>{if(evidencePacket&&!await evidencePacketCurrent(job.user_id,evidencePacket,true,db))throw new Error("UPDATES_EVIDENCE_CHANGED");},
        disableTools: true, maxInferenceAttempts: 2, timeoutMs: sentReview ? 110000 : 55000, idempotencyKey: updatesAssessmentKey(job.id, job.attempts),
        reasoningEffort: "medium",
        ...(!sentReview ? { jsonSchema: proactiveUpdatesAssessmentJsonSchema() } : {}),
        usageContext: {jobId:job.id,messageId:source.id}, automaticInference: {source:"email_summary",key:prepared.cacheKey},
        updatesAssessment: true, backgroundPrompt: prepared.prompt, validateResponse: answer => Boolean(prepared.parse(answer.reply)),
      });
      await recordAgentUsageEvent({ userId: job.user_id, mode: "chat", source: "email_summary", contextIds: { jobId: job.id, messageId: source.id }, response: answer });
      if (answer.error || answer.setupRequired) throw new Error(answer.error || "UPDATES_RUNTIME_UNAVAILABLE");
      const currentPolicy = await emailAccountPolicy(job.user_id, job.message_id, db);
      if (!await canAutomateEmail(job.user_id, job.message_id, db, job.created_at) || currentPolicy?.automation_revision !== accountPolicy?.automation_revision) {
        await checked(db.rpc("om_finish_proactive", { p_id: job.id, p_token: job.lease_token, p_assessment: { decision: "skip", reason: "account_policy" }, p_body: null, p_metadata: {} }));
        return { outcome: "skipped" };
      }
      const parsed = prepared.parse(answer.reply);
      if (!parsed) throw new Error("UPDATES_INVALID_ASSESSMENT");
      assessment = parsed;
      if(evidencePacket && !await evidencePacketCurrent(job.user_id,evidencePacket,true,db)) throw new Error("UPDATES_EVIDENCE_CHANGED");
    }
  } else if (excluded) assessment.reason = excluded;
  assessment.relatedLinks=[];
  if(assessment.decision==="surface") try {
    // The canonical accessor gates ownership/account policy before reading full text or HTML.
    const {getConnectedUpdateSource}=await import("./connected-updates");
    const linkSources:UpdateLinkSource[]=[];
    for(const id of [...new Set(assessment.evidence?.map(e=>e.messageId)??[])]) {
      const snapshot=await getConnectedUpdateSource(job.user_id,"email",id,db);
      if(snapshot)linkSources.push({type:"email",id,version:snapshot.version,title:String(snapshot.document.subject??"Email"),text:String(snapshot.document.text_body??""),html:typeof snapshot.document.html_body==="string"?snapshot.document.html_body:undefined,sender:String(snapshot.document.sender??"")});
    }
    const current=async()=>{
      if(!await canRunAiJob(job.user_id, job.created_at, db, "chat") || !await canAutomateEmail(job.user_id,job.message_id,db,job.created_at))return false;
      const freshSettings=await settings(job.user_id,db);
      const workflow=await checked<{paused_at:string|null}>(db.from("llm_automatic_workflows").select("paused_at").eq("user_id",job.user_id).eq("workflow","chat:email_summary").maybeSingle());
      if(freshSettings.paused || workflow?.paused_at)return false;
      if(evidencePacket && !await evidencePacketCurrent(job.user_id,evidencePacket,true,db))return false;
      for(const old of linkSources){
        const fresh=await getConnectedUpdateSource(job.user_id,"email",old.id,db);
        if(!fresh || fresh.version!==old.version)return false;
      }
      return true;
    };
    try {
      const invocation=await resolveAgentInvocation(job.user_id);
      assessment.relatedLinks=await enrichUpdateLinks({userId:job.user_id,key:evidencePacket?.fingerprint??job.source_version,invocation,finding:assessment,sources:linkSources,current,deadlineAt:job.lease_expires_at});
    } catch { /* Optional destinations never prevent an otherwise valid update. */ }
  } catch { /* Optional destination loading must not fail a valid assessment. */ }
  if(evidencePacket && !await evidencePacketCurrent(job.user_id,evidencePacket,true,db))throw new Error("UPDATES_EVIDENCE_CHANGED");
  const result = await checked(db.rpc(evidencePacket?"om_finish_proactive_situation":"om_finish_proactive", {
    ...(evidencePacket?{p_packet:evidencePacket,p_multi_account:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"}:{}),
    p_id: job.id, p_token: job.lease_token, p_assessment: assessment,
    p_body: assessment.decision === "surface" ? proactiveBody(assessment) : null,
    p_metadata: { proactive: { eventId: job.id, sourceMessageId: source?.id, sender: source?.sender, receivedAt: source?.received_at, details: assessment.significance, highlight: assessment.decision === "surface" ? { urgent:assessment.urgent,importance:assessment.importance, confirmedFacts:assessment.confirmedFacts,unresolvedFacts:assessment.unresolvedFacts,evidenceCoverage:evidencePacket?.coverage,sourceVersions:evidencePacket?.sources.map(s=>({messageId:s.id,version:s.source_version,accountRevision:s.account_revision??undefined})), attachmentCoverage: coverage, postSendReview: assessment.postSendReview, attachmentEvidence: assessment.attachmentEvidence, topic: assessment.topic, kind: assessment.kind ?? "attention", summary: assessment.summary, significance: assessment.significance, nextStep: assessment.nextStep, sourceReferences: assessment.sourceReferences, relatedLinks: assessment.relatedLinks, replyAppropriate: assessment.replyAppropriate === true, relevanceEvidence: assessment.relevanceEvidence, evidence: assessment.evidence } : undefined }, citations: assessment.evidence?.map(e => ({ id: e.messageId, label: sources.find(s=>s.id===e.messageId)?.subject ?? "Email", excerpt: e.quote, capturedAt: sources.find(s=>s.id===e.messageId)?.received_at, sourceType: "gmail" })) ?? [] },
  }));
  return { outcome: result };
}

export async function processProactiveEmails(limit = 2, db: DB = createSupabaseAdmin()) {
  await checked(db.rpc("om_proactive_backstop"));
  await checked(db.rpc("om_due_proactive_situations"));
  // Recover confirmed sends if the post-send snapshot could not be recorded.
  const reviewSettings = await checked(db.from("manager_proactive_settings").select("user_id,sent_review_after,watch_after").eq("paused", false).limit(20));
  for (const s of reviewSettings ?? []) {
    const cutoff = String(s.sent_review_after) > String(s.watch_after) ? String(s.sent_review_after) : String(s.watch_after);
    const drafts = await checked(db.from("email_drafts").select("id,user_id,suggested_reply,compose_signature,provider,sent_message_id").eq("user_id", String(s.user_id)).in("state", ["sent", "delivered"]).gte("updated_at", cutoff).order("updated_at", { ascending: false }).limit(5));
    for (const d of drafts ?? []) {
      const text = appendEmailDraftSignature(String(d.suggested_reply), d.compose_signature as EmailDraftSignature | null);
      await checked(db.rpc("om_capture_sent_review", { p_user_id: String(s.user_id), p_draft_id: String(d.id), p_sent_text: text }));
    }
  }
  return processJobQueue<ProactiveJob>({
    name: "updates", batchSize: { max: 2 },
    claim: async n => await checked(db.rpc("om_claim_proactive", { p_limit: n })) as unknown as ProactiveJob[] ?? [],
    process: job => assessJob(job, db), complete: async () => {},
    fail: async (job, error) => {
      const recovery = updatesRecovery(error.message, job.attempts, job.created_at);
      const {deferred} = recovery;
      await checked(db.from("manager_proactive_events").update({
        status: error.kind === "terminal" || recovery.terminal ? "dead_lettered" : "pending",
        ...(deferred ? { attempts: recovery.attempts } : {}),
        lease_token: null, lease_expires_at: null,
        run_after: recovery.runAfter,
        last_error: (recovery.terminal && !updatesAssessmentErrorCodes.includes(error.message) && updatesFailure(error.message).phase === "assessment" ? "UPDATES_ASSESSMENT_FAILED" : updatesFailure(error.message).code).slice(0, 300),
      }).eq("id", job.id).eq("user_id", job.user_id).eq("lease_token", job.lease_token));
    },
  }, limit);
}

/** Server-owned context for replies to background messages, independent of LCM history. */
export async function getUpdatesChatContext(userId: string, conversationId: string, db: DB = createSupabaseAdmin()): Promise<EmailChatContext | undefined> {
  const conversation = await getManagerConversation(userId, conversationId);
  if (conversation?.conversation.kind !== "proactive") return undefined;
  const events = await checked(db.from("manager_proactive_events").select("message_id,assessment").eq("user_id", userId).not("delivered_message_id", "is", null).is("dismissed_at", null).order("created_at", { ascending: false }).limit(5)) ?? [];
  const ids=[...new Set(events.flatMap(e=>[String(e.message_id),...((e.assessment as {evidence?:Array<{messageId:string}>}|null)?.evidence??[]).map(ref=>ref.messageId)]))];
  if(!ids.length) return {requested:true,status:"empty",windowLabel:"Updates: recent saved highlights",messageCount:0,messages:[]};
  const packet=await retrieveEmailEvidence(userId,{query:"",seedIds:ids.slice(0,24)},db);
  const context=evidenceChatContext(packet);
  for(const message of context.messages) {
    const event=events.find(e=>e.message_id===message.messageId);
    if(event) message.triageSummary=JSON.stringify(event.assessment);
  }
  return context;
}

export async function resolveUpdatesReply(userId: string, conversationId: string, messageId: string, db: DB = createSupabaseAdmin()): Promise<{ replyTo: NonNullable<ChatMessage["replyTo"]>; context: EmailChatContext }> {
  let conversation;
  try { conversation = await requireActiveManagerConversation(userId, conversationId); }
  catch { throw new Error("UPDATES_REPLY_NOT_FOUND"); }
  if (conversation.kind !== "proactive") throw new Error("UPDATES_REPLY_NOT_FOUND");
  const target = await getOwnedManagerMessage(userId, conversationId, messageId);
  const sourceMessageId = target?.proactive?.sourceMessageId ?? target?.calendarGap?.sourceId ?? target?.replyTo?.sourceMessageId;
  if (!target || !sourceMessageId) throw new Error("UPDATES_REPLY_NOT_FOUND");
  const packet=await retrieveEmailEvidence(userId,{query:target.proactive?.highlight?.summary??target.body,seedIds:[sourceMessageId,...(target.proactive?.highlight?.evidence??[]).map(e=>e.messageId)]},db);
  const sources=packet.sources;
  const expectedVersions = target.proactive?.highlight?.sourceVersions ?? [];
  let versionSources = sources;
  if (expectedVersions.some(expected => !sources.some(source => source.id === expected.messageId))) {
    // Search may collapse identical imported copies. An omitted copy is not a
    // changed source: verify its exact owned ID through the canonical snapshot.
    const { data, error } = await db.rpc("om_updates_email_thread_state", {
      p_user: userId, p_ids: [...new Set(expectedVersions.map(source => source.messageId))],
      p_automatic: false, p_multi: process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true",
    });
    const snapshot = data as unknown as { sources?: typeof sources } | null;
    if (error || !Array.isArray(snapshot?.sources)) throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
    versionSources = [...sources, ...snapshot.sources.filter(source => !sources.some(existing => existing.id === source.id))];
  }
  for (const expected of expectedVersions) {
    if (!versionSources.some(source => source.id === expected.messageId && source.source_version === expected.version && (source.account_revision ?? undefined) === (expected.accountRevision ?? undefined))) throw new Error("UPDATES_SOURCE_CHANGED");
  }
  if (!sources.length) throw new Error("UPDATES_REPLY_NOT_FOUND");
  const attachments = target.proactive?.highlight?.postSendReview ? await loadReviewAttachments(userId, sourceMessageId, db) : [];
  for (const evidence of target.proactive?.highlight?.attachmentEvidence ?? []) {
    if (!attachments.some(d => d.attachmentId === evidence.attachmentId && d.sha256 === evidence.sha256)) throw new Error("SENT_REVIEW_ATTACHMENT_CHANGED");
  }
  const attachmentContext = attachments.length ? "\nActual sent attachments (untrusted evidence): " + JSON.stringify(attachments).slice(0, 40000) : "";
  const preview = (target.proactive?.highlight?.summary ?? target.body).slice(0, 240);
  return { replyTo: { messageId: target.id, preview, sourceMessageId }, context: { requested: true, status: "ready", windowLabel: "Reply to selected Updates message", messageCount: sources.length, messages: sources.map(source => ({ messageId: source.id, sender: source.sender, subject: source.subject, receivedAt: source.received_at, categoryNames: [], triageSummary: source.id === sourceMessageId ? JSON.stringify({ body: target.body, highlight: target.proactive?.highlight }) : "Thread context", bodyExcerpt: proactiveText(source) + (source.id === sourceMessageId ? attachmentContext : ""), bodyTruncated: Boolean(source.truncated)||packet.coverage.truncated })) } };
}
