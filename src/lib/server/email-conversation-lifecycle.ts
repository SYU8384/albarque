import type { AgentEmailTriageResult, AgentRequestPayload, EmailConversationAssessment } from "@/lib/types";
import { normalizeFullEmailBody } from "@/lib/email-body-text";
import type { SupabaseLike } from "./email-triage-types";
import { resolveAgentInvocation } from "./agent-invocation";
import { recordAgentUsageEvent } from "./agent-usage";
import { getAiCapabilities } from "./ai-capabilities";
import { messageRowToInboundEmailEvent } from "./email-triage-message";
import type { EmailMessageTriageRow } from "./email-triage-types";
import { assertEmailAutomationCurrent } from "./email-account-policy";

type Context = NonNullable<AgentRequestPayload["emailConversationContext"]>;
export type ConversationSnapshot = { context: Context; versions: unknown; authoredBody: string; completeMembership?: boolean };

/** Keep quoted requests out of lifecycle evidence, in all supported mail languages. */
export function latestAuthoredBody(body: string) {
  return normalizeFullEmailBody({ textBody: body }).split(/\n(?:On .+wrote:|Le .+écrit\s*:|Am .+schrieb.+:|在.+写道[：:]|.+さんは書きました[：:]|[-_]{2,}\s*(?:Original Message|Forwarded message|原始邮件|転送メッセージ)|(?:From|发件人|差出人)\s*[:：])/i)[0]
    .split("\n").filter(line => !/^\s*>/.test(line)).join("\n").trim();
}
export function nextBusinessCheck(now: Date) {
  const date = new Date(now); let days = 0;
  while (days < 3) { date.setUTCDate(date.getUTCDate() + 1); if (![0, 6].includes(date.getUTCDay())) days++; }
  return date.toISOString();
}
/** Mail hard-wraps lines and a model quotes across the wrap, so quotes are compared without whitespace. */
const squash = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
export const WAITING_ON_SENT_CONFIDENCE = 0.75;
/** Evidence gates are independent of the model's confidence claim. */
export function lifecycleDecision(context: Context, assessment: EmailConversationAssessment | undefined, authoredBody: string, now = new Date()) {
  let state = assessment?.nextActor ?? "uncertain";
  const latest = context.messages[context.messages.length - 1];
  const cites = (body: string) => { const text = squash(body); return Boolean(assessment?.evidence.some(quote => quote.trim().length >= (/[\u3040-\u30ff\u3400-\u9fff]/u.test(quote) ? 3 : 8) && text.includes(squash(quote)))); };
  const citesLatest = cites(authoredBody);
  // After the account owner's own sent mail, Waiting is the cheap mistake: it carries a check date
  // and returns for review. The request may also sit in an earlier message they sent, not this one.
  const waitingOnSent = state === "other" && latest?.direction === "outgoing";
  const citesOwnRequest = waitingOnSent && context.messages.slice(0, -1).some(message => message.direction === "outgoing" && cites(latestAuthoredBody(message.body)));
  // The owner's own sent reply that finishes an exchange: the owner already did the work, so an
  // owner-approved, lower bar closes it. The evidence may be in the reply or in the mail it answers.
  const answeredByOwner = state === "resolved" && latest?.direction === "outgoing" &&
    context.messages.slice(0, -1).some(message => message.direction === "incoming");
  const citesAnsweredRequest = answeredByOwner && context.messages.slice(0, -1).some(message => message.direction === "incoming" && cites(latestAuthoredBody(message.body)));
  const minimumConfidence = waitingOnSent || answeredByOwner ? WAITING_ON_SENT_CONFIDENCE : 0.9;
  if (!context.complete || !latest || (state !== "uncertain" && (!assessment || assessment.confidence < minimumConfidence))) state = "uncertain";
  if ((state === "other" || state === "resolved") && !citesLatest && !citesOwnRequest && !citesAnsweredRequest) state = "uncertain";
  // A courtesy-only response, system message or bounce cannot close an obligation.
  const substantive = authoredBody.replace(/(?:thank(?:s| you)|many thanks|best regards|regards|received|noted|acknowledged|ok(?:ay)?|got it|谢谢|感谢|收到|了解|承知しました|ありがとうございます|よろしくお願いします)[!！.。,，\s]*/giu, "").trim();
  if (state === "resolved" && (substantive.length === 0 || assessment!.confidence < (answeredByOwner ? WAITING_ON_SENT_CONFIDENCE : 0.95))) state = "uncertain";
  if (/auto[- ]?reply|automatic reply|out of (?:the )?office|delivery (?:status|failure)|undeliverable|自动回复|自動返信|不在通知/i.test(authoredBody)) state = "uncertain";
  let nextCheckAt: string | null = null;
  let overdue = false;
  if (state === "other") {
    const requested = Date.parse(assessment?.nextCheckAt ?? "");
    nextCheckAt = Number.isFinite(requested) && requested > now.getTime() && requested < now.getTime() + 730 * 86400000 ? new Date(requested).toISOString() : latest?.nextCheckAt ?? nextBusinessCheck(new Date(latest!.receivedAt));
    if (Date.parse(nextCheckAt) <= now.getTime()) { state = "uncertain"; nextCheckAt = null; overdue = true; }
  }
  const preserve = context.messages.at(-2)?.queue === "waiting" && (context.messages.at(-2)?.disposition ?? "inbox") === "inbox" && ((substantive.length === 0 && authoredBody.length > 0) || /auto[- ]?reply|automatic reply|out of (?:the )?office|自动回复|自動返信|不在通知/i.test(authoredBody));
  return { state, preserve, nextCheckAt, reason: overdue ? "The expected response has not arrived. Review whether to follow up." : assessment?.reason?.slice(0, 1000) || "The next step is unclear; review this conversation." };
}
export async function loadConversationSnapshot(userId: string, messageId: string, db: SupabaseLike): Promise<ConversationSnapshot | null> {
  const result = await db.rpc("om_email_conversation_snapshot", { p_user: userId, p_message: messageId });
  if (!result) return null;
  if (result.error) throw new Error(result.error.message);
  const data = result.data as { complete: boolean; versions: unknown; messages: Array<{ id: string; direction: "incoming" | "outgoing"; sender: string; recipients: string[]; text_body: string | null; html_body: string | null; truncated?: boolean; received_at: string; triage_queue: string | null; triage_disposition?: string; next_check_at?: string }> } | null;
  if (!data?.messages?.length) return null;
  const latest = data.messages[data.messages.length - 1];
  if (latest.id !== messageId) return null; // Never act on an older exchange.
  let complete = data.complete;
  let remaining = 8000;
  const messages = [...data.messages].reverse().map(m => {
    const withoutQuotesHtml = m.html_body?.split(/<blockquote\b|<[^>]+(?:gmail_quote|yahoo_quoted|divRplyFwdMsg)/i)[0];
    const normalizedFull = normalizeFullEmailBody({ textBody: m.text_body, htmlBody: withoutQuotesHtml });
    const authored = latestAuthoredBody(normalizedFull);
    const raw = authored || normalizeFullEmailBody({ textBody: m.text_body, htmlBody: m.html_body });
    const limit = Math.min(2000, remaining);
    if (raw.length > limit || m.truncated) complete = false;
    const body = raw.slice(0, limit); remaining -= body.length;
    return { id: m.id, direction: m.direction, sender: m.sender, recipients: m.recipients, body, receivedAt: m.received_at, queue: m.triage_queue, disposition: m.triage_disposition, nextCheckAt: m.next_check_at };
  }).reverse();
  return { context: { latestMessageId: messageId, complete, now: new Date().toISOString(), messages }, versions: data.versions, completeMembership: data.complete, authoredBody: latestAuthoredBody(normalizeFullEmailBody({ textBody: latest.text_body, htmlBody: latest.html_body?.split(/<blockquote\b|<[^>]+(?:gmail_quote|yahoo_quoted|divRplyFwdMsg)/i)[0] })) };
}
export async function applyConversationLifecycle(userId: string, messageId: string, snapshot: ConversationSnapshot, triage: AgentEmailTriageResult | undefined, db: SupabaseLike) {
  const decision = lifecycleDecision(snapshot.context, triage?.conversation, snapshot.authoredBody);
  const priorObligation = snapshot.context.messages.slice(0, -1).some(message => message.direction === "outgoing" || message.queue === "waiting");
  if (snapshot.context.messages.at(-1)?.direction === "incoming" && !priorObligation && decision.state !== "other") return { applied: false, reason: "ordinary_incoming_triage" };
  if (decision.state === "other" && snapshot.context.messages.at(-1)?.direction === "incoming" && triage && (triage.flags.length || ["reply", "do", "decide"].includes(triage.action ?? ""))) decision.state = "uncertain";
  if (decision.preserve) {
    const kept = await db.rpc("om_apply_email_conversation_lifecycle", { p_user: userId, p_message: messageId, p_versions: snapshot.versions, p_state: "preserve", p_reason: decision.reason, p_next_check: null });
    if (kept.error) throw new Error(kept.error.message);
    if ((kept.data as { reason?: string } | null)?.reason === "stale") throw new Error("Conversation changed during assessment; retry with current context.");
    return kept.data;
  }
  // Work/security flags and requests cannot be auto-closed by a contradictory model field.
  if (decision.state === "resolved" && (!triage || triage.flags.length || ["reply", "do", "decide", "wait"].includes(triage.action ?? ""))) decision.state = "uncertain";
  await assertEmailAutomationCurrent();
  const result = await db.rpc("om_apply_email_conversation_lifecycle", { p_user: userId, p_message: messageId, p_versions: snapshot.versions, p_state: decision.state, p_reason: decision.reason, p_next_check: decision.state === "other" ? decision.nextCheckAt : null });
  if (result.error) throw new Error(result.error.message);
  if ((result.data as { reason?: string } | null)?.reason === "stale") throw new Error("Conversation changed during assessment; retry with current context.");
  return result.data;
}

export async function triageOutgoingConversation(userId: string, messageId: string, db: SupabaseLike, options: { runtimeModel?: string; preserveModelAssignment?: boolean }, reason: string) {
  const snapshot = await loadConversationSnapshot(userId, messageId, db);
  if (!snapshot) return;
  if (reason === "automatic_conversation_due") {
    const due = await db.rpc("om_apply_email_conversation_lifecycle", { p_user: userId, p_message: messageId, p_versions: snapshot.versions, p_state: "due", p_reason: "The expected response has not arrived. Review whether to follow up.", p_next_check: null });
    if (due.error) throw new Error(due.error.message);
    return;
  }
  const ai = await getAiCapabilities(userId, db);
  if (!ai.permitted) return;
  const row = await db.from("email_messages").select("*").eq("user_id", userId).eq("id", messageId).single();
  if (row.error || !row.data) throw new Error(row.error?.message ?? "Sent email not found.");
  if (row.data.triage_disposition !== "inbox" || row.data.triage_user_locked_fields?.some((field: string) => field === "queue" || field === "disposition") || row.data.matched_rule_id || row.data.matched_organization_rule_id) return;
  const invocation = await resolveAgentInvocation(userId);
  const event = messageRowToInboundEmailEvent(row.data as EmailMessageTriageRow, userId);
  let triage: AgentEmailTriageResult | undefined;
  let usageRecorded = false;
  try {
    const response = await invocation.run({ mode: "triage_email_event", userMessage: "Determine the next actor after this confirmed sent email. Classify from the account owner's perspective using the exact exchange.", inboundEmailEvent: event, emailTriageLabels: [], emailConversationContext: snapshot.context }, { automaticInference: { source: "email_triage", key: JSON.stringify({ direction: "outgoing", versions: snapshot.versions }) }, usageContext: { messageId }, model: options.runtimeModel, preserveModelAssignment: options.preserveModelAssignment, disableTools: true });
    triage = response.emailTriage;
    await recordAgentUsageEvent({ userId, mode: "triage_email_event", source: "email_triage", contextIds: { messageId }, response, runtimeModel: options.runtimeModel, success: Boolean(triage) && !response.error, errorClass: response.error ? "runtime_error" : triage ? undefined : "missing_email_triage" }, db);
    usageRecorded = true;
    if (response.error || !triage) throw new Error(response.error || "Conversation assessment is unavailable.");
  } catch (error) {
    // Leave the confirmed send intact; the durable triage job retains retry/capacity behavior.
    if (!usageRecorded) await recordAgentUsageEvent({ userId, mode: "triage_email_event", source: "email_triage", contextIds: { messageId }, runtimeModel: options.runtimeModel, success: false, errorClass: error instanceof Error ? error.name : "runtime_error" }, db);
    throw error;
  }
  await applyConversationLifecycle(userId, messageId, snapshot, triage, db);
}

export async function admitConversationEvent(userId: string, messageId: string, db: SupabaseLike) {
  const prepared = await db.rpc("om_prepare_conversation_presentation", { p_user: userId, p_message: messageId });
  if (prepared?.error) throw new Error(prepared.error.message);
  const result = await db.rpc("om_admit_email_conversation_event", { p_user: userId, p_message: messageId });
  if (result?.error) throw new Error(result.error.message);
}
