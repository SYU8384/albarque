import { smtpSenderCheckPendingReason } from "@/lib/smtp-sender-check";
import { isSmtpSenderCheck, smtpSenderCheckTriage } from "./smtp-sender-check-triage";
import { prepareEmailInsert } from "./email-persistence-json";
import { mailDatabaseFailureMetadata } from "./mail-sync-diagnostics";
import { admitConversationEvent } from "./email-conversation-lifecycle";
import { createHash } from "crypto";
import { evidenceTriageMode } from "@/lib/email-triage-evidence";
import { buildEmailCardPreview } from "@/lib/email-card-preview";
import {
  decodeMimeAttachmentHeaderFilename,
  isDegradedAttachmentFilename,
  resolveAttachmentFilename,
} from "@/lib/email-attachments";
import type { EmailAttachmentSummary, InboundEmailEvent } from "@/lib/types";
import { getEmailDomain } from "./email-config";
import { extractEmailAddress, findRouteKey } from "./email-routing";
import { createSupabaseAdmin } from "./supabase-admin";
import { enqueueSentEmailLearning } from "./email-learning";
import { applyActiveOrganizationTriageRules } from "./organization-triage-rule-store";
import { enqueueEmailTriageJob } from "./email-triage";
import { buildTriageInsertFields, deterministicBroadcastTriageDecision, fallbackEmailTriageV2, fallbackTriageSignals, shouldSkipLlmEmailTriage } from "./email-triage-classification";
import { deterministicAutoCategoryLabelIds } from "./email-triage-label-policy";
import { ensureDefaultEmailLabels, getEmailLabelIdsForSlugs, hydrateEmailLabelsForMessages, listEmailLabels } from "./email-triage-label-store";
import { applyEmailTriageUpdate } from "./email-triage-mutations";
import { applyExplicitEmailTriageRule, emailTriagePatchRespectingUserRules } from "./email-triage-rules";
import { isOwnSentCrossAccountCopy } from "./email-triage-message";
import type { EmailMessageTriageRow } from "./email-triage-types";
import { displayNameFromAddress, normalizeAddress, normalizeEmailContentId } from "./email-service-types";
import {EmailServiceDeliveryError} from "./email-service-types";
import type { EmailAttachmentRow, EmailMessageRow } from "./email-service-types";
import { findRouteByKey, getFirstConfiguredConnector } from "./email-connectors";
import { observeFreeNewsletterShadow } from "./free-newsletter-shadow";
import { parseGmailForwardingConfirmation } from "./email-forwarding";
import { isSupportVerificationForward } from "./support-verification-mail";
import { persistEmailCalendarInvites } from "./email-calendar-invites";
import { routeMutedConversationArrival } from "./email-mute";
import { finishSearchImport, searchImportInsertFields, type SearchImport } from "./email-search-import";

type RouteInboundEmailOptions = {
  sentReceipt?: string;
  legacyGmailConnector?: { id: string; userId: string };
  onTriageJobEnqueued?: (job: { userId: string; messageId: string }) => void | Promise<void>;
  attachmentBytesById?: Map<string, Buffer>;
  account?: { id: string; userId: string; provider: import("@/lib/email-accounts").MailProvider; generation: number; leaseId: string };
  /** Older mail fetched by a whole-mailbox search: stored in its provider mailbox state, never triaged. */
  searchImport?: SearchImport;
};

export async function routeInboundEmail(
  event: Omit<InboundEmailEvent, "userId" | "provider" | "verificationMatched">,
  options: RouteInboundEmailOptions = {}
) {
  if (event.direction !== "outgoing" && isSupportVerificationForward(event)) {
    return { routed: false as const, excluded: "support_verification" as const };
  }
  const supabase = createSupabaseAdmin();
  const route = await findRouteByKey(event.routeKey);

  if (!route) {
    return { routed: false as const };
  }

  if (options.account) {
    if (options.account.userId !== route.user_id) throw new Error("Mailbox owner mismatch.");
    const { data, error } = await supabase.from("email_accounts").select("id").eq("id",options.account.id).eq("user_id",route.user_id).eq("status","connected").eq("enabled",true).eq("generation",options.account.generation).eq("lease_id",options.account.leaseId).gt("lease_until",new Date().toISOString()).maybeSingle();
    if(error || !data) throw new Error("Mailbox lease expired.");
  }
  if (options.legacyGmailConnector && options.legacyGmailConnector.userId !== route.user_id) {
    throw new Error("Mailbox owner mismatch.");
  }
  const svixOrEmailId = event.resendEmailId;
  const duplicate = await supabase
    .from("email_messages")
    .select("id,account_id,direction,classifier_source,triage_decision_evidence,triage_reason")
    .eq("user_id", route.user_id)
    .eq("resend_email_id", event.resendEmailId)
    .maybeSingle();

  if (duplicate.data) {
    if(options.account) {
      if(duplicate.data.account_id && duplicate.data.account_id !== options.account.id) throw new Error("Message belongs to another mailbox.");
      if(!duplicate.data.account_id) {const {error}=await supabase.from("email_messages").update({account_id:options.account.id}).eq("user_id",route.user_id).eq("id",duplicate.data.id).is("account_id",null);if(error)throw new Error("Unable to associate imported message.");}
    }
    await persistEmailAttachmentRows(route.user_id, duplicate.data.id, event.attachments, supabase, options.attachmentBytesById);
    await persistEmailCalendarInvites({ db: supabase, userId: route.user_id, messageId: duplicate.data.id, accountId: duplicate.data.account_id ?? options.account?.id, attachments: event.attachments, bytesById: options.attachmentBytesById });
    // Gmail supplies the real transport headers for our confirmed sent snapshot.
    if (event.direction === "outgoing") await supabase.from("email_messages").update({ message_id: event.messageId, ...(event.gmailMessageId ? {gmail_message_id:event.gmailMessageId} : {}), gmail_thread_id: event.gmailThreadId ?? null, references_header: event.references, in_reply_to: event.inReplyTo ?? null }).eq("user_id", route.user_id).eq("id", duplicate.data.id).like("message_id", "<albarque-review-%");
    if (duplicate.data.triage_reason === smtpSenderCheckPendingReason || options.searchImport) return { routed: true as const, duplicate: true as const };
    await admitConversationEvent(route.user_id, duplicate.data.id, supabase);
    await recoverPendingInboundQueue(route.user_id,duplicate.data,options,supabase);
    return { routed: true as const, duplicate: true as const };
  }

  const verificationMatched = Boolean(route.verification_token && bodyContains(event, route.verification_token));

  if (verificationMatched && !route.forwarding_verified) {
    await supabase
      .from("email_routes")
      .update({
        forwarding_verified: true,
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq("user_id", route.user_id);
  }

  const connector = options.account || options.legacyGmailConnector
    ? null
    : await getFirstConfiguredConnector(route.user_id);
  const provider = options.account?.provider ?? (options.legacyGmailConnector ? "gmail" : connector?.provider ?? null);
  let attributedAccountId = options.account?.id;
  if (!options.account && process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true") {
    const accounts = supabase.from("email_accounts")
      .select("id,enabled")
      .eq("user_id", route.user_id)
      .eq("provider", provider);
    const legacy = await (options.legacyGmailConnector
      ? accounts.eq("legacy_connector_id", options.legacyGmailConnector.id)
      : accounts.not("legacy_connector_id", "is", null)).maybeSingle();
    if (legacy.error) throw new Error("Could not resolve the legacy mailbox account.");
    if (legacy.data?.enabled === false) throw new Error("Email account is paused.");
    if (legacy.data) attributedAccountId = legacy.data.id;
  }

  const senderCheck = !verificationMatched && process.env.ALBARQUE_INDEPENDENT_SMTP === "true" &&
    await isSmtpSenderCheck(route.user_id, {
      sender: event.from, subject: event.subject, textBody: event.text, htmlBody: event.html, recipients: event.to,
      direction: event.direction, gmailLabels: event.gmailLabels,
    }, supabase);
  const fallback = fallbackEmailTriageV2(event, {
    verificationMatched,
    providerConfirmation: false,
  });
  const providerTrash = event.gmailLabels?.includes("TRASH");
  const providerPlacement = evidenceTriageMode() && !verificationMatched &&
    (providerTrash || event.gmailLabels?.includes("SPAM"));
  const ownSentCrossAccountCopy = event.direction !== "outgoing" && !verificationMatched && !providerPlacement &&
    await isOwnSentCrossAccountCopy(route.user_id, {
      sender: event.from,
      normalized_from_email: event.normalizedFromEmail ?? extractEmailAddress(event.from).toLowerCase(),
      recipients: event.to,
      cc: event.cc,
    }, supabase);
  const useEvidence = evidenceTriageMode() && event.direction !== "outgoing" &&
    !verificationMatched && !providerPlacement && !ownSentCrossAccountCopy;
  const needsEvidence = useEvidence && fallback.deterministic !== "sign_in_link";
  const triage = senderCheck ? smtpSenderCheckTriage : ownSentCrossAccountCopy ? {
    ...fallback, queue: "fyi" as const, priority: "low" as const,
    disposition: "inbox" as const, flags: [], labelSlugs: [], dueAt: undefined,
    confidence: undefined, reason: "Copy of an email sent from another of your connected accounts.",
    source: "system" as const, summary: event.subject, suggestedAction: "No action needed; sent from another connected account.",
  } : needsEvidence ? {
    ...fallback, queue: "review" as const, priority: "medium" as const,
    disposition: "inbox" as const, flags: [], labelSlugs: [], dueAt: undefined,
    confidence: undefined, reason: "Waiting for evidence-based review.",
    summary: "", suggestedAction: "",
  } : providerPlacement && providerTrash ? {
    ...fallback, disposition: "trash" as const, queue: "fyi" as const, priority: "low" as const,
    reason: "Gmail moved this message to Trash.", source: "gmail_label" as const,
    flags: [], labelSlugs: [], dueAt: undefined, summary: event.subject, suggestedAction: "",
  } : fallback;
  const deterministicBroadcast = useEvidence || ownSentCrossAccountCopy ? undefined : deterministicBroadcastTriageDecision(event);
  const llmSkipDecision = needsEvidence || providerPlacement || ownSentCrossAccountCopy ? undefined : shouldSkipLlmEmailTriage(event, triage);
  const needsLlmConfirmation =
    !ownSentCrossAccountCopy &&
    !llmSkipDecision?.skip &&
    triage.source === "fallback" &&
    triage.disposition === "inbox";
  const now = new Date().toISOString();
  const card = buildEmailCardPreview({
    subject: event.subject,
    textBody: event.text,
    htmlBody: event.html
  });
  const { payload: messageInsert, repairedFields } = prepareEmailInsert({
      user_id: route.user_id,
      route_key: event.routeKey,
      resend_email_id: svixOrEmailId,
      provider,
      ...(attributedAccountId ? {account_id:attributedAccountId} : {}),
      sender: event.from,
      recipients: event.to,
      cc: event.cc,
      bcc: event.bcc,
      subject: event.subject,
      text_body: event.text,
      html_body: event.html,
      message_id: event.messageId,
      references_header: event.references,
      ...(process.env.ALBARQUE_INDEPENDENT_SMTP === "true" && attributedAccountId && event.originalRecipientHints?.length
        ? {original_recipient_hints: event.originalRecipientHints} : {}),
      in_reply_to: event.inReplyTo,
      attachment_summaries: sanitizedAttachmentSummaries(event.attachments),
      verification_matched: verificationMatched,
      normalized_from_email: event.normalizedFromEmail ?? extractEmailAddress(event.from).toLowerCase(),
      return_path: event.returnPath ?? null,
      dkim_domain: event.dkimDomain ?? null,
      spf_result: event.spfResult ?? null,
      dmarc_result: event.dmarcResult ?? null,
      list_id: event.listId ?? null,
      list_unsubscribe: event.listUnsubscribe ?? null,
      ...(event.mailingListMetadata ? {mailing_list_metadata:event.mailingListMetadata} : {}),
      bulk_indicators: event.bulkIndicators ?? [],
      forwarding_source: event.forwardingSource ?? "unknown",
      gmail_labels: event.gmailLabels ?? [],
      gmail_thread_id: event.gmailThreadId ?? null,
      gmail_message_id: event.gmailMessageId ?? null,
      direction: event.direction ?? "incoming",
      classifier_source: ownSentCrossAccountCopy ? "policy_guard" : triage.source,
      matched_rule_id: null,
      llm_called: false,
      triage_decision_evidence: ownSentCrossAccountCopy
        ? {
            source: triage.source,
            reason: triage.reason,
            policyGuard: triage.reason,
            skippedLlm: true,
            skipReason: "cross_account_own_sent_copy",
            needsLlmConfirmation: false,
          }
        : llmSkipDecision?.skip
        ? {
            source: triage.source,
            reason: llmSkipDecision.reason,
            evidence: llmSkipDecision.evidence,
            ...(deterministicBroadcast ? { broadcastSignals: deterministicBroadcast.broadcast.signals } : {}),
            skippedLlm: true,
            skipReason: llmSkipDecision.reason
          }
        : {
            source: triage.source,
            reason: triage.reason,
            fallbackSignals: fallbackTriageSignals(event, triage),
            ...(needsLlmConfirmation ? { needsLlmConfirmation: true } : {})
          },
      ...buildTriageInsertFields(triage, now),
      card_preview: card.preview,
      card_content_flags: card.flags,
      card_updated_at: now,
      received_at: event.receivedAt,
      // Mail already read in the provider arrives read. The receive time stands in for the
      // unknown read time so imports do not look like reads that happened today.
      ...(event.providerRead ? { opened_at: event.receivedAt } : {}),
      ...(options.searchImport ? searchImportInsertFields(event, options.searchImport, now) : {})
  });
  if (card.unicodeBoundaryAdjusted || repairedFields.length) {
    console.warn("[mail-import] repaired unicode", {
      previewBoundaryAdjusted: Boolean(card.unicodeBoundaryAdjusted),
      normalizedFieldCount: repairedFields.length,
      sourceBodyRepaired: repairedFields.includes("text_body") || repairedFields.includes("html_body"),
      previewRepaired: repairedFields.includes("card_preview"),
      metadataRepaired: repairedFields.some(field => !["text_body", "html_body", "card_preview"].includes(field)),
    });
  }
  const { data: message, error: messageError } = await supabase
    .from("email_messages")
    .insert(messageInsert)
    .select("*")
    .single();

  if (messageError) {
    if (messageError.code === "23505" && messageError.message.includes("email_messages_user_id_resend_email_id_key")) {
      const recovered = await supabase
        .from("email_messages")
        .select("id,direction,classifier_source,triage_decision_evidence")
        .eq("user_id", route.user_id)
        .eq("resend_email_id", event.resendEmailId)
        .maybeSingle();
      if (recovered.data) {
        await persistEmailAttachmentRows(route.user_id, recovered.data.id, event.attachments, supabase, options.attachmentBytesById);
        await persistEmailCalendarInvites({ db: supabase, userId: route.user_id, messageId: recovered.data.id, accountId: attributedAccountId, attachments: event.attachments, bytesById: options.attachmentBytesById });
        await recoverPendingInboundQueue(route.user_id,recovered.data,options,supabase);
        return { routed: true as const, duplicate: true as const };
      }
    }
    if (options.legacyGmailConnector && event.gmailMessageId &&
        messageError.code === "23505" && messageError.message.includes("email_messages_gmail_message_idx")) {
      // Native sync may already have stored this Gmail ID under a different
      // import key. The index is owner-wide, so leave that mailbox's copy intact.
      const stored = await supabase.from("email_messages")
        .select("id")
        .eq("user_id", route.user_id)
        .eq("gmail_message_id", event.gmailMessageId)
        .maybeSingle();
      if (!stored.error && stored.data) return { routed: true as const, duplicate: true as const };
    }
    console.error("[mail-import-store] failed", { ...mailDatabaseFailureMetadata(messageError) });
    throw new Error(messageError.message);
  }

  await persistEmailMessageParticipants(route.user_id, message.id, event, supabase);
  await persistEmailAttachmentRows(route.user_id, message.id, event.attachments, supabase, options.attachmentBytesById);
  await persistEmailCalendarInvites({ db: supabase, userId: route.user_id, messageId: message.id, accountId: attributedAccountId, attachments: event.attachments, bytesById: options.attachmentBytesById });
  // Older mail fetched by search skips sent-mail learning, rules, triage, work extraction, Updates and Today.
  if (options.searchImport) {
    await finishSearchImport(route.user_id, message.id, supabase);
    return { routed: true as const, duplicate: false as const, searchImport: true as const };
  }
  // A delivery check stays reviewable and is not a sent-mail writing sample or a conversation obligation.
  if (senderCheck) return { routed: true as const, duplicate: false as const };
  if (event.direction === "outgoing") {
    void enqueueSentEmailLearning({ userId: route.user_id, sourceKind: provider === "gmail" ? "gmail_sent" : "provider_sent", sourceFingerprint: options.account && options.sentReceipt ? `account-sent:${options.account.id}:${options.sentReceipt}` : undefined, emailMessageId: message.id, db: supabase }).catch((error) => {
      console.error("[email-learning] could not enqueue Gmail sent mail:", error instanceof Error ? error.message : String(error));
    });
  }
  await applyDeterministicInboundCategoryMatches(route.user_id, message as EmailMessageTriageRow, supabase);

  const providerConfirmation = parseGmailForwardingConfirmation(message as EmailMessageRow);
  if (providerConfirmation) {
    const setupTriage = fallbackEmailTriageV2(event, {
      verificationMatched: false,
      providerConfirmation: true
    });
    await supabase
      .from("email_messages")
      .update({
        ...buildTriageInsertFields(setupTriage, new Date().toISOString())
      })
      .eq("id", message.id);
    return { routed: true as const, duplicate: false as const, providerConfirmation: true as const };
  }

  if (triage.labelSlugs.length > 0) {
    try {
      await ensureDefaultEmailLabels(route.user_id, supabase);
      const labelIds = await getEmailLabelIdsForSlugs(route.user_id, triage.labelSlugs, supabase);
      if (labelIds.length > 0) {
        await supabase.from("email_message_labels").insert(labelIds.map((labelId) => ({
          user_id: route.user_id,
          message_id: message.id,
          label_id: labelId,
          source: triage.source,
          confidence: triage.confidence ?? null,
          reason: triage.reason
        })));
      }
    } catch (error) {
      console.error("[email-service] fallback label assignment failed:", error);
    }
  }

  if (verificationMatched) {
    return { routed: true as const, duplicate: false as const, verificationMatched: true as const };
  }
  if (providerPlacement) return { routed: true as const, duplicate: false as const };

  // A muted conversation keeps later mail out of the Inbox: it is stored archived and skips
  // rules, triage, work extraction and Updates. Being newly added to To unmutes it instead.
  if (await routeMutedConversationArrival(route.user_id, message as EmailMessageRow, supabase) === "muted") {
    return { routed: true as const, duplicate: false as const, muted: true as const };
  }

  await admitConversationEvent(route.user_id, message.id, supabase);

  let currentMessageForPrecedence = message as EmailMessageTriageRow;
  let matchedRuleId: string | undefined;
  let userRuleRoutesMail = false;
  let organizationPriorityApplied = false;
  let ruleChecksSucceeded = true;
  try {
    const ruleMatch = await applyExplicitEmailTriageRule(route.user_id, message.id, supabase);
    if (ruleMatch.matched) {
      currentMessageForPrecedence = ruleMatch.message;
      matchedRuleId = ruleMatch.rule.id;
      userRuleRoutesMail = ruleMatch.claimedFields.some(field => field === "queue" || field === "disposition");
    }
  } catch (error) {
    ruleChecksSucceeded = false;
    console.error("[email-service] explicit email triage rule failed:", error);
  }

  if (matchedRuleId && (!useEvidence || userRuleRoutesMail)) {
    return {
      routed: true as const,
      duplicate: false as const,
      triageRuleMatched: true as const,
      triageRuleId: matchedRuleId
    };
  }
  if (ownSentCrossAccountCopy) {
    return {
      routed: true as const,
      duplicate: false as const,
      ...(matchedRuleId ? { triageRuleMatched: true as const, triageRuleId: matchedRuleId } : {})
    };
  }

  try {
    const organizationRuleMatch = await applyActiveOrganizationTriageRules(route.user_id, message.id, supabase);
    if (organizationRuleMatch.matched && organizationRuleMatch.priorityOnly) {
      currentMessageForPrecedence = organizationRuleMatch.message as EmailMessageTriageRow;
      organizationPriorityApplied = true;
    } else if (organizationRuleMatch.matched) {
      return {
        routed: true as const,
        duplicate: false as const,
        organizationRuleMatched: true as const,
        organizationRuleIds: organizationRuleMatch.ruleIds
      };
    }
  } catch (error) {
    ruleChecksSucceeded = false;
    console.error("[email-service] organization triage rule failed:", error);
  }

  if (ruleChecksSucceeded && !matchedRuleId && process.env.ALBARQUE_FREE_TRIAGE_SHADOW === "true") {
    await observeFreeNewsletterShadow(event, currentMessageForPrecedence, supabase);
  }

  if (llmSkipDecision?.skip) {
    const patch = emailTriagePatchRespectingUserRules(currentMessageForPrecedence, {
      queue: llmSkipDecision.classification.queue,
      ...(organizationPriorityApplied ? {} : { priority: llmSkipDecision.classification.priority }),
      disposition: llmSkipDecision.classification.disposition,
      flags: llmSkipDecision.classification.flags,
      dueAt: llmSkipDecision.classification.dueAt ?? null,
      confidence: llmSkipDecision.classification.confidence ?? null,
      reason: llmSkipDecision.classification.reason
    });
    await applyEmailTriageUpdate(route.user_id, message.id, patch, "fallback", supabase);
    const priorEvidence = currentMessageForPrecedence.triage_decision_evidence && typeof currentMessageForPrecedence.triage_decision_evidence === "object"
      ? currentMessageForPrecedence.triage_decision_evidence as Record<string, unknown>
      : {};
    await supabase
      .from("email_messages")
      .update({
        triage_summary: llmSkipDecision.classification.summary,
        triage_suggested_action: llmSkipDecision.classification.suggestedAction,
        classifier_source: matchedRuleId ? "user_rule" : llmSkipDecision.classification.source,
        matched_rule_id: matchedRuleId ?? null,
        matched_organization_rule_id: null,
        llm_called: false,
        triage_decision_evidence: {
          ...priorEvidence,
          source: llmSkipDecision.classification.source,
          reason: llmSkipDecision.reason,
          evidence: llmSkipDecision.evidence,
          ...(deterministicBroadcast ? { broadcastSignals: deterministicBroadcast.broadcast.signals } : {}),
          skippedLlm: true,
          skipReason: llmSkipDecision.reason
        }
      })
      .eq("user_id", route.user_id)
      .eq("id", message.id);
    return {
      routed: true as const,
      duplicate: false as const,
      ...(matchedRuleId ? { triageRuleMatched: true as const, triageRuleId: matchedRuleId } : {})
    };
  }

  await persistInboundQueue(route.user_id,message.id,options,supabase);

  return {
    routed: true as const,
    duplicate: false as const,
    ...(matchedRuleId ? { triageRuleMatched: true as const, triageRuleId: matchedRuleId } : {})
  };
}

async function recoverPendingInboundQueue(userId:string,row:{id:string;direction?:string;classifier_source?:string;triage_decision_evidence?:unknown},options:RouteInboundEmailOptions,db:ReturnType<typeof createSupabaseAdmin>){
 const evidence=row.triage_decision_evidence as {needsLlmConfirmation?:boolean;skippedLlm?:boolean}|null;
 if(row.direction==="outgoing"||!["fallback","user_rule"].includes(row.classifier_source??"")||evidence?.needsLlmConfirmation!==true||evidence.skippedLlm===true)return;
 await persistInboundQueue(userId,row.id,options,db);
}
async function persistInboundQueue(userId:string,messageId:string,options:RouteInboundEmailOptions,db:ReturnType<typeof createSupabaseAdmin>){
 try{const queued=await enqueueEmailTriageJob(userId,messageId,"inbound",db);if(queued.enqueued)safelyNotifyTriageJobEnqueued(options.onTriageJobEnqueued,{userId,messageId});}
 catch{throw new EmailServiceDeliveryError("Email saved; processing queue is unavailable. Retry delivery.",true);}
}

async function applyDeterministicInboundCategoryMatches(
  userId: string,
  message: EmailMessageTriageRow,
  supabase: ReturnType<typeof createSupabaseAdmin>
) {
  try {
    const labels = await listEmailLabels(userId, { status: "active" }, supabase);
    const currentAssignments = (await hydrateEmailLabelsForMessages(userId, [message.id], supabase)).get(message.id) ?? [];
    const labelIds = deterministicAutoCategoryLabelIds(labels, currentAssignments, message);
    if (labelIds.length === 0) return;
    const { error } = await supabase.from("email_message_labels").upsert(
      labelIds.map((labelId) => ({
        user_id: userId,
        message_id: message.id,
        label_id: labelId,
        source: "system",
        confidence: 1,
        reason: "Matched active automatic category by visible sender domain."
      })),
      { onConflict: "message_id,label_id", ignoreDuplicates: true }
    );
    if (error) throw new Error(error.message);
  } catch (error) {
    console.error("[email-service] deterministic inbound category assignment failed:", error);
  }
}

function safelyNotifyTriageJobEnqueued(
  callback: RouteInboundEmailOptions["onTriageJobEnqueued"],
  job: { userId: string; messageId: string }
) {
  if (!callback) return;

  try {
    const result = callback(job);
    if (result && typeof (result as Promise<void>).catch === "function") {
      (result as Promise<void>).catch((error) => {
        console.error("[email-service] triage job enqueue callback failed:", error);
      });
    }
  } catch (error) {
    console.error("[email-service] triage job enqueue callback failed:", error);
  }
}

async function persistEmailMessageParticipants(
  userId: string,
  messageId: string,
  event: Pick<InboundEmailEvent, "from" | "to" | "cc" | "bcc">,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const rows = [
    ...emailParticipantRows(userId, messageId, "from", [event.from]),
    ...emailParticipantRows(userId, messageId, "to", event.to),
    ...emailParticipantRows(userId, messageId, "cc", event.cc),
    ...emailParticipantRows(userId, messageId, "bcc", event.bcc)
  ];
  if (rows.length === 0) return;
  const { error } = await db
    .from("email_message_participants")
    .upsert(rows, { onConflict: "user_id,message_id,role,email_normalized" });
  if (error) {
    console.error("[email-service] email participant persistence failed:", error.message);
  }
}

async function persistEmailAttachmentRows(
  userId: string,
  messageId: string,
  attachments: EmailAttachmentSummary[],
  db: ReturnType<typeof createSupabaseAdmin>,
  bytesByAttachmentId?: Map<string, Buffer>
) {
  if (!Array.isArray(attachments) || attachments.length === 0) return;
  const { data: existingData } = await db
    .from("email_attachments")
    .select("id, filename, content_id, content_sha256, provider_attachment_id, storage_path")
    .eq("user_id", userId)
    .eq("message_id", messageId);
  const existingRows = (existingData ?? []) as Array<Pick<EmailAttachmentRow, "id" | "filename" | "content_id" | "content_sha256" | "provider_attachment_id" | "storage_path">>;

  const rows = [];
  for (const attachment of attachments) {
    let filename = resolveAttachmentFilename(
      attachment.filename,
      decodeMimeAttachmentHeaderFilename(attachment.disposition, ["filename", "name"]),
    );
    const contentType = attachment.contentType || "application/octet-stream";
    const bytes = attachment.id ? bytesByAttachmentId?.get(attachment.id) : undefined;
    const storedContent = await storeInboundAttachmentContent({
      userId,
      messageId,
      contentType,
      downloadUrl: attachment.downloadUrl,
      bytes,
      db
    });
    const contentId = normalizeEmailContentId(attachment.contentId) ?? null;
    const providerAttachmentId = attachment.id ?? null;

    const matchingExisting = existingRows.filter(
      (existing) =>
        (storedContent.contentSha256 && existing.content_sha256 === storedContent.contentSha256) ||
        (providerAttachmentId && existing.provider_attachment_id === providerAttachmentId),
    );
    if (isDegradedAttachmentFilename(filename)) {
      const cleanExisting = matchingExisting.find(
        (existing) => !isDegradedAttachmentFilename(existing.filename),
      );
      if (cleanExisting) {
        filename = cleanExisting.filename;
      } else if (storedContent.contentSha256) {
        const { data: sameHashRows } = await db
          .from("email_attachments")
          .select("filename,content_sha256")
          .eq("user_id", userId)
          .eq("content_sha256", storedContent.contentSha256)
          .limit(10);
        const cleanMatch = ((sameHashRows ?? []) as Array<{ filename?: string | null }>).find(
          (row) => !isDegradedAttachmentFilename(row.filename),
        );
        if (cleanMatch?.filename) {
          filename = cleanMatch.filename;
        }
      }
    } else {
      for (const existing of matchingExisting) {
        const isStalePlaceholder = Boolean(storedContent.storagePath && !existing.storage_path);
        if (!isStalePlaceholder && isDegradedAttachmentFilename(existing.filename)) {
          await db
            .from("email_attachments")
            .update({ filename })
            .eq("user_id", userId)
            .eq("id", existing.id);
          existing.filename = filename;
        }
      }
    }

    if (storedContent.storagePath) {
      const stalePlaceholders = existingRows.filter(
        (existing) =>
          !existing.storage_path &&
          ((providerAttachmentId && existing.provider_attachment_id === providerAttachmentId) ||
           (existing.filename === filename && (existing.content_id ?? null) === contentId))
      );
      if (stalePlaceholders.length > 0) {
        await db
          .from("email_attachments")
          .delete()
          .eq("user_id", userId)
          .in("id", stalePlaceholders.map((p) => p.id));
      }
    } else {
      const hasStoredMatch = existingRows.some(
        (existing) =>
          Boolean(existing.storage_path) &&
          existing.filename === filename &&
          (existing.content_id ?? null) === contentId
      );
      if (hasStoredMatch) continue;

      const hasExistingPlaceholder = existingRows.some(
        (existing) =>
          !existing.storage_path &&
          ((providerAttachmentId && existing.provider_attachment_id === providerAttachmentId) ||
           (existing.filename === filename && (existing.content_id ?? null) === contentId))
      );
      if (hasExistingPlaceholder) continue;
    }

    rows.push({
      user_id: userId,
      message_id: messageId,
      filename,
      content_type: contentType,
      size_bytes: typeof attachment.size === "number" ? attachment.size : null,
      disposition: attachment.disposition ?? null,
      content_id: contentId,
      provider_attachment_id: providerAttachmentId,
      storage_bucket: "email-attachments",
      storage_path: storedContent.storagePath,
      content_sha256: storedContent.contentSha256
    });
  }
  // Gmail can give a replayed byte stream a fresh attachment id. A verified
  // content hash is therefore the primary identity whenever bytes are stored.
  const fingerprintedRows = rows.filter((row) => row.content_sha256);
  const identifiedRows = rows.filter((row) => !row.content_sha256 && row.provider_attachment_id);
  const unidentifiedRows = rows.filter((row) => !row.content_sha256 && !row.provider_attachment_id);
  const results = await Promise.all([
    fingerprintedRows.length > 0
      ? db.from("email_attachments").upsert(fingerprintedRows, {
        onConflict: "user_id,message_id,content_sha256",
        ignoreDuplicates: true
      })
      : Promise.resolve({ error: null }),
    identifiedRows.length > 0
      ? db.from("email_attachments").upsert(identifiedRows, { onConflict: "user_id,message_id,provider_attachment_id" })
      : Promise.resolve({ error: null }),
    unidentifiedRows.length > 0
      ? db.from("email_attachments").upsert(unidentifiedRows, { onConflict: "user_id,message_id,filename,content_id" })
      : Promise.resolve({ error: null })
  ]);
  for (const result of results) {
    if (result.error) {
      console.error("[email-service] email attachment metadata persistence failed:", result.error.message);
    }
  }
}

function sanitizedAttachmentSummaries(attachments: EmailAttachmentSummary[]) {
  return attachments.map(({ downloadUrl: _downloadUrl, ...attachment }) => ({
    ...attachment,
    filename: resolveAttachmentFilename(
      attachment.filename,
      decodeMimeAttachmentHeaderFilename(attachment.disposition, ["filename", "name"]),
    ),
  }));
}

async function storeInboundAttachmentContent({
  userId,
  messageId,
  contentType,
  downloadUrl,
  bytes,
  db
}: {
  userId: string;
  messageId: string;
  contentType: string;
  downloadUrl?: string;
  bytes?: Buffer;
  db: ReturnType<typeof createSupabaseAdmin>;
}) {
  try {
    let buffer: Buffer | undefined = bytes;
    if (!buffer && downloadUrl) {
      const response = await fetch(downloadUrl);
      if (!response.ok) return { storagePath: null, contentSha256: null };
      buffer = Buffer.from(await response.arrayBuffer());
    }
    if (!buffer) return { storagePath: null, contentSha256: null };
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    // The fingerprint is intentionally independent of Gmail's mutable
    // attachment id and filename, which may both differ across replayed API
    // deliveries of the same message bytes.
    const path = `${userId}/${messageId}/${contentSha256}`;
    const { error } = await db.storage.from("email-attachments").upload(path, buffer, {
      contentType,
      upsert: true
    });
    if (error) {
      console.error("[email-service] email attachment content persistence failed:", error.message);
      return { storagePath: null, contentSha256: null };
    }
    return { storagePath: path, contentSha256 };
  } catch (error) {
    console.error(
      "[email-service] email attachment content persistence failed:",
      error instanceof Error ? error.message : "unknown error"
    );
    return { storagePath: null, contentSha256: null };
  }
}

function emailParticipantRows(
  userId: string,
  messageId: string,
  role: "from" | "to" | "cc" | "bcc",
  values: string[]
) {
  const seen = new Set<string>();
  return values.flatMap((value) => {
    const email = normalizeAddress(extractEmailAddress(value) || value);
    if (!email || seen.has(email)) return [];
    seen.add(email);
    return [{
      user_id: userId,
      message_id: messageId,
      role,
      email,
      email_normalized: email,
      display_name: displayNameFromAddress(value),
      domain: email.split("@")[1] ?? null
    }];
  });
}

export async function rememberWebhookEvent(svixId: string | null, resendEmailId: string | null, eventType: string) {
  const supabase = createSupabaseAdmin();

  if (!svixId && !resendEmailId) {
    return { duplicate: false };
  }

  const { error } = await supabase.from("processed_email_webhook_events").insert({
    svix_id: svixId,
    resend_email_id: resendEmailId,
    event_type: eventType
  });

  if (!error) {
    return { duplicate: false };
  }

  if (error.code === "23505") {
    return { duplicate: true };
  }

  throw new Error(error.message);
}

export function routeKeyFromRecipients(recipients: string[]) {
  return findRouteKey(recipients, getEmailDomain());
}

function bodyContains(event: Omit<InboundEmailEvent, "userId" | "provider" | "verificationMatched">, token: string) {
  return event.subject.includes(token) || event.text.includes(token) || Boolean(event.html?.includes(token));
}
