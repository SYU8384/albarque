import { mergeSmtpSenderOptions, suggestReplySender, type ReplySenderSuggestion } from "@/lib/smtp-sender-options";
import { admitConversationEvent } from "./email-conversation-lifecycle";
import { hydrateSentFollowUpContext } from "./email-sent-follow-up-context";
import { assertLegacyMailEnabled } from "./legacy-mail-account-policy";
import { mergeAccountDraftingPreferences } from "@/lib/email-account-preferences";
import { accountSendReceipt, nativeSendId } from "@/lib/email-accounts";
import { MailAccountError, MailAccountReadOnlyError, connectorForAccount, loadMailAccount, claimMailAccount, releaseMailAccount, listMailAccounts, mailAccountReadOnly } from "./mail-accounts";
import { gmailMailSenders, requireMailSender } from "./mail-senders";
import { authorizedSmtpSender, submitIndependentMail, SmtpSubmissionRejected } from "./independent-smtp";
import { assertSameSmtpDraftSender, bindSmtpDraftSender } from "./email-draft-sender";
import { createMailAdapter, MailSendNotSent } from "./mail-adapters";
import { profileSelfEmails } from "@/lib/email-self-identities";
import { prepareReplyPresentation, renderReplyPresentation, normalizeReplyGreeting } from "@/lib/email-reply-presentation";
import { validateRecipientAddresses } from "@/lib/email-draft-recipients";
import { randomUUID } from "crypto";
import { contactEmails } from "@/lib/contact-emails";
import { resolveAgentInvocation } from "./agent-invocation";
import { normalizeFullEmailBody } from "@/lib/email-body-text";
import { joinForwardDraft, splitForwardDraft } from "@/lib/email-forward-draft-body";
import { renderBasicEmailFormatting } from "@/lib/email-basic-format";
import { sanitizeEmailHtmlBody } from "@/lib/email-html-sanitizer";
import { appendEmailDraftSignature, greetingTemplateForLanguage, normalizeEmailDraftSignature, normalizeEmailDraftingPreferences, resolveReplyStyle, renderEmailReplyHtml, sanitizeDraftReplyBody } from "@/lib/email-drafting-preferences";
import { detectEmailLanguage, namePlaceholderFor, normalizeEmailLanguage, REPLY_NAME_PLACEHOLDERS } from "@/lib/email-language";
import { hasSavedReplyPlaceholder } from "@/lib/email-saved-replies";
import type { EmailChatContext, EmailDraftSignature, EmailDraftingPreferences, EmailDraftState, EmailAttachmentSummary, AgentResponsePayload, EmailProvider, InboundEmailEvent, PendingEmailDraft, EmailRecipientSuggestion, Workspace } from "@/lib/types";
import { relevantUpdatePassages } from "@/lib/updates-policy";
import { evidenceTerms, retrieveEmailEvidence, type EvidenceSource } from "./email-evidence";
import { loadReviewAttachments, type ReviewAttachment } from "./sent-review-attachments";
import { EmailServiceConfigError, DraftingUnavailableError, getEmailDomain, isDraftFailClosed } from "./email-config";
import { extractEmailAddress } from "./email-routing";
import { createSupabaseAdmin } from "./supabase-admin";
import { listMailboxSentMessages } from "./email-sent-mailbox";
import { decryptForUser, encryptForUser } from "./user-data-keys";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { GMAIL_OAUTH_REAUTH_ERROR, GmailOAuthReauthRequiredError, refreshGmailAccessToken } from "./gmail-oauth";
import { sendThreadedReply } from "./smtp-relay";
import { sendResendThreadedReply } from "./resend-outbound";
import { GmailApiSendError, sendGmailApiMessage } from "./gmail-outbound";
import { storeWorkingMemoryWrites, type MemoryWriteServerSource } from "./memory-writes";
import { enqueueSentEmailLearning, getEmailWritingProfileGuidance } from "./email-learning";
import { getWorkspaceForUser } from "./workspace-store";
import { activeDraftStates, editableDraftStates, isEditableDraftState, inboundDraftState, inboxVisibleDraftStates, redactEmails, rejectDraftUpdate, saveDraftUpdate } from "./email-draft-lifecycle";
import { recordDraftFailureEvent } from "./draft-failure-telemetry";
import { recordAgentUsageEvent } from "./agent-usage";
import { buildEmailTriageFromRow } from "./email-triage-classification";
import { applyEmailTriageUpdate } from "./email-triage-mutations";
import { EmailServiceConflictError, EmailServiceDeliveryError, EmailServiceNotFoundError, displayNameFromAddress, normalizeAddress, normalizeEmailContentId } from "./email-service-types";
import type { EmailAttachmentRow, EmailConnectorRow, EmailDraftAttachmentRow, EmailDraftRow, EmailDraftStateRow, EmailMessageRow, EmailSendAfter, EmailSendAttemptRow, EmailSendClaimRow, EmailSendMethod, EmailSendResult } from "./email-service-types";
import { getConnector, getFirstConfiguredConnector, getFirstConfiguredConnectorForUser } from "./email-connectors";
import { applySentCalendarReply, calendarReplyForDraft } from "./calendar-invite-reply";

type DraftRecipients = {
  toEmail: string;
  ccEmails: string[];
  bccEmails: string[];
  replyMode: "reply_all" | "sender_only" | "custom";
};

function draftRecipientsForMessage(
  row: EmailMessageRow,
  connector?: Pick<EmailConnectorRow, "from_email"> | null,
  replyMode: "reply_all" | "sender_only" | "custom" = "reply_all",
  selfEmails: string[] = []
): DraftRecipients {
  const ownAddresses = new Set([...selfEmails.map(normalizeAddress), normalizeAddress(connector?.from_email), row.direction === "outgoing" ? normalizeAddress(extractEmailAddress(row.sender)) : undefined]);
  const toEmail = row.direction === "outgoing" ? normalizeEmailList(row.recipients ?? []).find(email => !ownAddresses.has(normalizeAddress(email))) ?? "" : extractEmailAddress(row.sender);
  const excluded = new Set(
    [
      normalizeAddress(toEmail),
      ...ownAddresses,
      ...normalizeEmailList([...(row.bcc ?? [])]).map(normalizeAddress)
    ].filter((value): value is string => Boolean(value))
  );

  const ccEmails = normalizeEmailList([...(row.recipients ?? []), ...(row.cc ?? [])]).filter((email) => {
    const normalized = normalizeAddress(email);
    return normalized ? !excluded.has(normalized) && !isAlbarqueRouteAddress(normalized) : false;
  });

  return {
    toEmail,
    ccEmails: replyMode === "sender_only" ? [] : ccEmails,
    bccEmails: [],
    replyMode
  };
}

function normalizeEmailList(values: string[]) {
  const seen = new Set<string>();
  return values.flatMap((value) => {
    const email = normalizeAddress(extractEmailAddress(value) || value);
    if (!email || seen.has(email)) return [];
    seen.add(email);
    return email;
  });
}

function isAlbarqueRouteAddress(email?: string) {
  if (!email) return false;
  return email.endsWith(`@${getEmailDomain().toLowerCase()}`);
}

export type EmailDraftRevisionReason = "initial" | "thread_reply" | "manual_revise" | "queue_change" | "regeneration";

type EmailDraftGenerationInput = string | {
  instructions?: string;
  replyLanguage?: string;
  currentDraft?: string;
  revisionFeedback?: string;
  revisionReason?: EmailDraftRevisionReason;
  expectedUpdatedAt?: string;
  backgroundJob?: { id: string; token: string; deadline: number };
  beforePersist?: () => Promise<void>;
};

function assertReceivingAccountKnown(message: Pick<EmailMessageRow, "account_id">) {
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" && !message.account_id) {
    throw new EmailServiceConflictError("The original receiving account could not be identified. Reconnect the original mailbox in Settings before replying.");
  }
}

async function appendEmailDraftRevision(
  supabase: Pick<ReturnType<typeof createSupabaseAdmin>, "from">,
  draft: { id: string; user_id: string; subject: string; suggested_reply: string; summary: string; action_items: string[] },
  revision: number,
  reason: EmailDraftRevisionReason
) {
  const { error } = await supabase
    .from("email_draft_revisions")
    .insert({
      draft_id: draft.id,
      user_id: draft.user_id,
      revision,
      subject: draft.subject,
      body: renderReplyPresentation(draft.suggested_reply, "compose_signature" in draft ? parseComposeSignature(draft.compose_signature) : undefined),
      summary: draft.summary,
      action_items: draft.action_items,
      reason
    });
  if (error) throw new Error(error.message);
}

async function loadDraftingContextForMessage(
  userId: string,
  row: EmailMessageRow,
  instructions: string,
  supabase: ReturnType<typeof createSupabaseAdmin>,
): Promise<{ currentAttachmentText: string; emailChatContext?: EmailChatContext }> {
  try {
    const queryText = [row.subject, row.text_body ?? "", instructions].filter(Boolean).join("\n").slice(0, 3000);
    const terms = evidenceTerms(queryText);
    const cjkSubTerms = [...new Set((queryText.normalize("NFKC").match(/[\p{Script=Han}\p{Script=Katakana}]{2,8}/gu) ?? []).flatMap(chunk =>
      chunk.length > 2 ? [chunk, chunk.slice(0, 2), chunk.slice(-2)] : [chunk]
    ))].slice(0, 16);
    const filenameTerms = [...new Set([...terms.map(term => term.toLowerCase()), ...cjkSubTerms.map(term => term.toLowerCase())])].filter(term => term.length >= 2);

    const { data: recentAttachments } = await supabase
      .from("email_attachments")
      .select("message_id,filename,disposition,content_id,storage_path")
      .eq("user_id", userId)
      .not("storage_path", "is", null)
      .order("created_at", { ascending: false })
      .limit(100);

    const messagesWithAttachments = new Set<string>();
    const filenameScores = new Map<string, number>();
    for (const att of (recentAttachments ?? []) as Array<{ message_id?: string; filename?: string; disposition?: string | null; content_id?: string | null; storage_path?: string | null }>) {
      if (!att.message_id || !att.storage_path || (att.disposition === "inline" && att.content_id)) continue;
      messagesWithAttachments.add(att.message_id);
      if (att.message_id === row.id) continue;
      const name = (att.filename ?? "").normalize("NFKC").toLowerCase();
      if (!name) continue;
      const score = filenameTerms.reduce((acc, term) => acc + (name.includes(term) ? 1 : 0), 0);
      if (score > 0) filenameScores.set(att.message_id, Math.max(filenameScores.get(att.message_id) ?? 0, score));
    }
    const attachmentSeedIds = [...filenameScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id]) => id);

    const workspace = await getWorkspaceForUser(userId);
    let packetSources: EvidenceSource[] = [];
    try {
      const packet = await retrieveEmailEvidence(
        userId,
        {
          query: queryText,
          seedIds: [row.id, ...attachmentSeedIds],
          automatic: false,
          workspace,
        },
        supabase,
      );
      packetSources = packet.sources;
    } catch {
      packetSources = [];
    }

    const formatFiles = (files: ReviewAttachment[], maxChars: number) => {
      const parts: string[] = [];
      let truncated = false;
      let remaining = maxChars;
      for (const file of files) {
        if (file.status !== "read" || !file.sections.length) {
          if (file.status === "too_large") truncated = true;
          continue;
        }
        truncated ||= Boolean(file.truncated);
        const body = file.sections.map(section => `[${section.location}] ${section.text}`).join("\n");
        const header = `Attachment: ${file.filename}\n`;
        if (remaining <= header.length) {
          truncated = true;
          break;
        }
        const slice = body.slice(0, remaining - header.length);
        if (slice.length < body.length) truncated = true;
        parts.push(header + slice);
        remaining -= header.length + slice.length + 2;
      }
      return { text: parts.join("\n\n"), truncated };
    };

    const currentHasAttachments =
      messagesWithAttachments.has(row.id) ||
      (Array.isArray(row.attachment_summaries) && row.attachment_summaries.length > 0);
    const currentFiles = currentHasAttachments
      ? await loadReviewAttachments(userId, row.id, supabase).catch(() => [])
      : [];
    const currentAttachmentFormatted = formatFiles(currentFiles, 3500);

    const relatedCandidates = packetSources.filter(source => source.id !== row.id).slice(0, 8);
    if (!relatedCandidates.length) {
      return { currentAttachmentText: currentAttachmentFormatted.text, emailChatContext: undefined };
    }

    const relatedIds = relatedCandidates.map(source => source.id);
    const { data: relatedAttRows } = await supabase
      .from("email_attachments")
      .select("message_id,disposition,content_id,storage_path")
      .eq("user_id", userId)
      .in("message_id", relatedIds)
      .not("storage_path", "is", null);
    for (const att of (relatedAttRows ?? []) as Array<{ message_id?: string; disposition?: string | null; content_id?: string | null; storage_path?: string | null }>) {
      if (att.message_id && att.storage_path && !(att.disposition === "inline" && att.content_id)) {
        messagesWithAttachments.add(att.message_id);
      }
    }

    const attachmentTargetIds = relatedCandidates
      .filter(source => messagesWithAttachments.has(source.id))
      .slice(0, 3)
      .map(source => source.id);
    const loadedRelatedAttachments = new Map<string, ReviewAttachment[]>();
    await Promise.all(
      attachmentTargetIds.map(async messageId => {
        const files = await loadReviewAttachments(userId, messageId, supabase).catch(() => []);
        if (files.length) loadedRelatedAttachments.set(messageId, files);
      }),
    );

    const messages: EmailChatContext["messages"] = relatedCandidates.map(source => {
      const bodyLimit = 1600;
      const baseExcerpt = source.text_body.length > bodyLimit
        ? relevantUpdatePassages(source.text_body, bodyLimit, queryText)
        : source.text_body;
      const files = loadedRelatedAttachments.get(source.id) ?? [];
      const formattedFiles = formatFiles(files, 2200);
      const bodyExcerpt = [baseExcerpt, formattedFiles.text].filter(Boolean).join("\n\n");
      return {
        messageId: source.id,
        sender: source.sender,
        subject: source.subject,
        receivedAt: source.received_at,
        direction: source.direction,
        sourceVersion: source.source_version,
        categoryNames: [],
        bodyExcerpt,
        bodyTruncated: Boolean(source.truncated) || source.text_body.length > bodyLimit || formattedFiles.truncated,
      };
    });

    return {
      currentAttachmentText: currentAttachmentFormatted.text,
      emailChatContext: {
        requested: true,
        status: "ready",
        windowLabel: "Relevant email threads and attachment excerpts",
        syncStatus: "stored",
        messageCount: messages.length,
        messages,
      },
    };
  } catch {
    return { currentAttachmentText: "", emailChatContext: undefined };
  }
}

export async function generateDraftForEmailMessage(
  userId: string,
  messageId: string,
  input: EmailDraftGenerationInput = ""
): Promise<PendingEmailDraft> {
  const request = typeof input === "string" ? { instructions: input } : input;
  const instructions = request.instructions?.trim() ?? "";
  const revisionFeedback = request.revisionFeedback?.trim() ?? "";
  const currentDraft = request.currentDraft?.trim() ?? "";
  const supabase = createSupabaseAdmin();
  const { data: existingDraft, error: existingError } = await supabase
    .from("email_drafts")
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .eq("draft_kind", "reply")
    .in("state", activeDraftStates)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }
  if (request.expectedUpdatedAt && (!existingDraft || existingDraft.updated_at !== request.expectedUpdatedAt)) {
    throw new EmailServiceConflictError("Draft changed. Refresh and review before revising.");
  }


  const { data: message, error: messageError } = await supabase
    .from("email_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .single();

  if (messageError || !message) {
    throw new Error(messageError?.message ?? "Email message not found.");
  }

  const row = message as EmailMessageRow;
  if (buildEmailTriageFromRow(row).disposition === "system_hidden") {
    throw new Error("Setup messages cannot be drafted.");
  }

  if (request.backgroundJob && existingDraft) {
    const { data, error } = await supabase.rpc("om_finish_proactive_draft", { p_user_id: userId, p_job_id: request.backgroundJob.id, p_token: request.backgroundJob.token, p_existing_draft_id: existingDraft.id });
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || !data[0]) throw new Error("Saved draft no longer exists.");
    return mapOwnedDraftRow(userId, data[0] as unknown as EmailDraftRow);
  }
  assertReceivingAccountKnown(row);
  const connector = row.account_id ? await connectorForAccount(userId,row.account_id) : await getFirstConfiguredConnector(userId);
  const provider = row.provider ?? connector?.provider ?? "gmail";
  const selfEmails = [...(row.direction === "outgoing" ? profileSelfEmails((await getWorkspaceForUser(userId)).canonicalMemoryEntries) : []),...(row.account_id ? (await listMailAccounts(userId)).map(account=>account.email) : [])];
  // Keep a saved transport pinned even if a different transport is now preferred for this address.
  const saved = existingDraft as (EmailDraftRow & {smtp_identity_id?: string | null; smtp_profile_revision?: string | null}) | null;
  let fromEmail = saved?.from_email ?? connector?.from_email ?? "";
  let smtpIdentityId = saved?.smtp_identity_id ?? undefined;
  if (!saved && row.account_id && process.env.ALBARQUE_INDEPENDENT_SMTP === "true") {
    const choice = await resolveManualReplySenders(userId, row, connector?.from_email ?? null);
    if (!choice.fromEmail) throw new EmailServiceConflictError("Choose a verified sender before preparing a reply.");
    fromEmail = choice.fromEmail;
    smtpIdentityId = choice.smtpIdentityId;
    selfEmails.push(...choice.senders);
    if (!smtpIdentityId && connector && fromEmail !== connector.from_email) {
      await rememberNativeAlias(userId, row.account_id, fromEmail);
    }
  }
  const smtp = await bindSmtpDraftSender(userId, smtpIdentityId, row.account_id ?? null, fromEmail, saved?.smtp_profile_revision ?? undefined);
  const brandedSignature = smtp ? parseComposeSignature(saved?.compose_signature) ?? smtp.signature : undefined;
  const recipients = draftRecipientsForMessage(row, {from_email:fromEmail}, "reply_all", selfEmails);
  const existingReply = existingDraft
    ? renderReplyPresentation(String((existingDraft as EmailDraftRow).suggested_reply ?? ""), parseComposeSignature((existingDraft as EmailDraftRow).compose_signature)).trim()
    : "";
  const revisionContext = revisionFeedback
    ? [
        "Current reply draft to revise:",
        currentDraft || existingReply,
        "",
        "User revision feedback:",
        revisionFeedback
      ].join("\n")
    : "";
  const replyLanguage = normalizeEmailLanguage(request.replyLanguage) || explicitReplyLanguage(instructions + "\n" + revisionFeedback) || (revisionFeedback ? normalizeEmailLanguage((existingDraft as EmailDraftRow | null)?.reply_language) : "") || detectEmailLanguage({subject: row.subject, text: row.text_body});
  const existingLanguage = normalizeEmailLanguage((existingDraft as EmailDraftRow | null)?.reply_language) || detectEmailLanguage({text: existingReply});
  const relatedContext = request.backgroundJob
    ? { currentAttachmentText: "", emailChatContext: undefined }
    : await loadDraftingContextForMessage(userId, row, [instructions, revisionFeedback].filter(Boolean).join("\n"), supabase);
  const event: InboundEmailEvent = {
    userId,
    provider,
    resendEmailId: "",
    routeKey: row.route_key ?? "",
    from: row.direction === "outgoing" ? recipients.toEmail : row.sender,
    to: row.recipients,
    cc: row.cc ?? [],
    bcc: row.bcc ?? [],
    subject: row.subject,
    text: [
      row.direction === "outgoing" ? "User-authored sent email; prepare a follow-up to the original recipients, not a reply to the user:\n" + (row.text_body ?? "") : row.text_body ?? "",
      relatedContext.currentAttachmentText ? `\n\nAttachments on this email:\n${relatedContext.currentAttachmentText}` : "",
      instructions ? `\n\nUser drafting instructions: ${instructions}` : "",
      revisionContext ? `\n\n${revisionContext}` : ""
    ].join(""),
    html: row.html_body ?? undefined,
    messageId: row.direction === "outgoing" && row.message_id.startsWith("<albarque-review-") ? row.in_reply_to ?? "" : row.message_id,
    references: row.references_header ?? [],
    inReplyTo: undefined,
    receivedAt: row.received_at,
    attachments: Array.isArray(row.attachment_summaries) ? row.attachment_summaries : [],
    verificationMatched: Boolean(row.verification_matched)
  };
  const generationStarted = performance.now();
  const draft = await buildDraftForEmail(event, {
    backgroundDeadline: request.backgroundJob?.deadline,
    telemetryMessageId: row.id,
    connector,
    isRevision: Boolean(revisionFeedback),
    replyLanguage,
    emailChatContext: relatedContext.emailChatContext,
    previousSignature: brandedSignature ?? (existingDraft && existingLanguage === replyLanguage ? parseComposeSignature((existingDraft as EmailDraftRow).compose_signature) : undefined)
  });
  const generationMs = performance.now() - generationStarted;
  const draftPayload = {
    user_id: userId,
    message_id: row.id,
    provider,
    draft_kind: "reply",
    to_email: existingDraft?.to_email ?? recipients.toEmail,
    to_emails: existingDraft?.to_emails?.length ? existingDraft.to_emails : [existingDraft?.to_email ?? recipients.toEmail],
    cc_emails: existingDraft?.cc_emails ?? recipients.ccEmails,
    bcc_emails: existingDraft?.bcc_emails ?? recipients.bccEmails,
    reply_mode: existingDraft?.reply_mode ?? recipients.replyMode,
    from_email: fromEmail,
    ...smtp?.columns,
    subject: row.subject,
    summary: draft.summary,
    suggested_reply: await encryptForUser(userId, draft.suggestedReply, supabase),
    action_items: draft.actionItems,
    reply_language: draft.replyLanguage ?? null,
    compose_signature: brandedSignature ?? draft.composeSignature,
    state: inboundDraftState,
    last_error: null,
    sent_message_id: null,
    send_method: null,
    updated_at: new Date().toISOString()
  };

  await request.beforePersist?.();
  if (request.backgroundJob) {
    if (Date.now() >= request.backgroundJob.deadline) throw new Error("Draft preparation expired. Retry.");
    const persistenceStarted = performance.now();
    const { data, error } = await supabase.rpc("om_finish_proactive_draft", { p_user_id: userId, p_job_id: request.backgroundJob.id, p_token: request.backgroundJob.token, p_payload: JSON.parse(JSON.stringify(draftPayload)) });
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || !data[0]) throw new Error("Could not save the prepared draft.");
    console.info("[updates-drafts] timing", { jobId: request.backgroundJob.id, generationMs: Math.round(generationMs), persistenceMs: Math.round(performance.now() - persistenceStarted) });
    return mapOwnedDraftRow(userId, data[0] as unknown as EmailDraftRow);
  }

  if (existingDraft) {
    const existing = existingDraft as EmailDraftRow & { user_id: string; revision_count?: number | null };
    if (!isEditableDraftState(existing.state)) {
      throw new EmailServiceConflictError(`Draft is ${existing.state} and cannot be replaced yet.`);
    }
    const nextRevision = (existing.revision_count ?? 0) + 1;
    const revisionReason: EmailDraftRevisionReason =
      request.revisionReason ?? (revisionFeedback ? "manual_revise" : "regeneration");
    const { data, error } = await supabase
      .from("email_drafts")
      .update({ ...draftPayload, revision_count: nextRevision, stale_reason: null, stale_at: null })
      .eq("user_id", userId)
      .eq("id", existing.id)
      .eq("updated_at", existing.updated_at)
      .in("state", editableDraftStates)
      .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
      .single();

    if (error) {
      throw new Error(error.message);
    }

    await appendEmailDraftRevision(supabase, { ...(data as EmailDraftRow), user_id: existing.user_id } as never, nextRevision, revisionReason);
    return mapOwnedDraftRow(userId, data as EmailDraftRow);
  }

  const { data, error } = await supabase
    .from("email_drafts")
    .insert({ ...draftPayload, revision_count: 1 })
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  const inserted = data as EmailDraftRow & { user_id: string };
  await appendEmailDraftRevision(supabase, inserted as never, 1, "initial");
  return mapOwnedDraftRow(userId, data as EmailDraftRow);
}

export async function regenerateEmailDraft(
  userId: string,
  draftId: string,
  input: { revisionFeedback?: string; revisionReason?: EmailDraftRevisionReason; expectedUpdatedAt?: string } = {}
): Promise<{ id: string }> {
  const supabase = createSupabaseAdmin();
  const { data: draft, error } = await supabase
    .from("email_drafts")
    .select("id, state, draft_kind, message_id")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!draft) throw new EmailServiceNotFoundError("Draft not found.");
  const editableState = (draft as { state?: string }).state;
  if (!isEditableDraftState(editableState as EmailDraftState)) {
    throw new EmailServiceConflictError(`Draft is ${editableState} and cannot be regenerated.`);
  }
  const messageId = (draft as { message_id?: string }).message_id;
  if (!messageId) throw new EmailServiceNotFoundError("Draft has no associated message.");
  const updated = await generateDraftForEmailMessage(userId, messageId, {
    revisionFeedback: input.revisionFeedback ?? "",
    revisionReason: input.revisionReason ?? "manual_revise",
    expectedUpdatedAt: input.expectedUpdatedAt
  });
  return { id: updated.id };
}

export async function suggestReplyCompletionForEmailMessage(
  userId: string,
  messageId: string,
  currentText = ""
): Promise<{ suggestion: string }> {
  const supabase = createSupabaseAdmin();
  const { data: message, error: messageError } = await supabase
    .from("email_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .single();

  if (messageError || !message) {
    throw new Error(messageError?.message ?? "Email message not found.");
  }

  const row = message as EmailMessageRow;
  if (buildEmailTriageFromRow(row).disposition === "system_hidden") {
    throw new Error("Setup messages cannot be drafted.");
  }

  assertReceivingAccountKnown(row);
  const connector = row.account_id ? await connectorForAccount(userId,row.account_id) : await getFirstConfiguredConnector(userId);
  const provider = row.provider ?? connector?.provider ?? "gmail";
  const invocation = await resolveAgentInvocation(userId);
  const workspace = invocation.workspace;
  const completionLanguage = detectEmailLanguage({ subject: row.subject, text: `${row.text_body ?? ""}\n${currentText}` }, workspace.localePreference === "ja" ? "ja" : workspace.localePreference === "zh-CN" ? "zh" : "en");
  const completionWritingProfile = await getEmailWritingProfileGuidance(userId, completionLanguage);
  const completionPreferences = await resolveEmailDraftingPreferences(userId, invocation.workspace, connector);
  const event: InboundEmailEvent = {
    userId,
    provider,
    resendEmailId: "",
    routeKey: row.route_key ?? "",
    from: row.direction === "outgoing" ? draftRecipientsForMessage(row, connector, "reply_all", profileSelfEmails(workspace.canonicalMemoryEntries)).toEmail : row.sender,
    to: row.recipients,
    cc: row.cc ?? [],
    bcc: row.bcc ?? [],
    subject: row.subject,
    text: [
      row.direction === "outgoing" ? "User-authored sent email; prepare a follow-up to the original recipients, not a reply to the user:\n" + (row.text_body ?? "") : row.text_body ?? "",
      currentText.trim() ? `\n\nCurrent user-written draft:\n${currentText.trim()}` : ""
    ].join(""),
    html: row.html_body ?? undefined,
    messageId: row.direction === "outgoing" && row.message_id.startsWith("<albarque-review-") ? row.in_reply_to ?? "" : row.message_id,
    references: row.references_header ?? [],
    inReplyTo: undefined,
    receivedAt: row.received_at,
    attachments: Array.isArray(row.attachment_summaries) ? row.attachment_summaries : [],
    verificationMatched: Boolean(row.verification_matched)
  };

  let result: AgentResponsePayload | undefined;
  try {
    result = await invocation.run({
      mode: "process_email_event",
      emailReplyStyle: resolveReplyStyle(completionPreferences, detectEmailLanguage({subject: row.subject, text: row.text_body}), row.sender),
      userMessage: [
        `Suggest the next short continuation for this reply draft: ${row.subject}`,
        "Return only JSON using emailDraft.suggestedReply. The suggestedReply must be body text only, with no Subject/To/From/Cc/Bcc headers.",
        "If the current user-written draft is present, continue it instead of replacing it. Preserve its language, paragraph breaks, greeting/closing style, and list formatting; return only the next coherent paragraph or lines. Do not mention connecting Gmail or Outlook when a connector is already configured.",
        completionWritingProfile
      ].join("\n"),
      inboundEmailEvent: event
    }, { disableTools: true });
    await recordAgentUsageEvent({
      userId,
      mode: "process_email_event",
      source: "email_draft",
      contextIds: { messageId: row.id },
      response: result,
      success: Boolean(result.emailDraft?.suggestedReply) && !result.error,
      errorClass: result.emailDraft?.suggestedReply ? (result.error ? "runtime_error" : undefined) : "missing_email_draft"
    });
  } catch (error) {
    await recordDraftFailureEvent({
      userId,
      messageId: row.id,
      stage: "draft_generation",
      error
    });
    return { suggestion: fallbackReplySuggestion(currentText) };
  }

  const body = sanitizeDraftReplyBody(result.emailDraft?.suggestedReply ?? "");
  return { suggestion: deriveReplySuggestion(currentText, body) || fallbackReplySuggestion(currentText) };
}

export async function listPendingEmailDrafts(userId: string): Promise<PendingEmailDraft[]> {
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("email_drafts")
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .eq("user_id", userId)
    // RSVP drafts are sent from the invite card and never shown as editable drafts.
    .not("draft_kind", "in", "(new,calendar_reply)")
    .in("state", inboxVisibleDraftStates)
    .order("updated_at", { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  const rows = (data ?? []) as EmailDraftRow[];
  return mapOwnedDraftRows(userId, rows, await loadDraftAttachments(userId, rows.map(row => row.id), supabase));
}

/** For source-linked review, including a reply that has already been sent. */
export async function getReplyDraftForMessage(userId: string, messageId: string): Promise<PendingEmailDraft | undefined> {
  const db = createSupabaseAdmin();
  const { data, error } = await db.from("email_drafts").select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .eq("user_id", userId).eq("message_id", messageId).or("draft_kind.is.null,draft_kind.eq.reply")
    .neq("state", "rejected").order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return undefined;
  const attachments = await loadDraftAttachments(userId, [data.id], db);
  return mapOwnedDraftRow(userId, data as EmailDraftRow, attachments.get(data.id));
}
export async function listEmailMailboxDrafts(userId: string, mailbox: "drafts" | "sent"): Promise<PendingEmailDraft[]> {
  const supabase = createSupabaseAdmin();
  const states = mailbox === "drafts" ? inboxVisibleDraftStates : ["sent", "delivered", "delivery_unknown"];
  const { data, error } = await supabase.from("email_drafts")
    // Original email bodies/HTML and provider payloads are not used by this list
    // or its compose/sent detail. Keep only the source envelope for reply defaults.
    .select("id,account_id,provider,draft_kind,from_email,to_email,to_emails,cc_emails,bcc_emails,reply_mode,subject,summary,suggested_reply,compose_signature,high_priority,reply_language,action_items,state,last_error,send_method,sent_message_id,created_at,updated_at,email_messages:email_messages!email_drafts_message_id_fkey(sender,recipients,cc,bcc,direction,received_at,attachment_summaries)")
    .eq("user_id", userId).neq("draft_kind", "calendar_reply").in("state", states).order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as EmailDraftRow[];
  const sentIds = rows.filter(row => ["sent", "delivered"].includes(row.state)).map(row => row.id);
  const [attachmentMap, mapped, attempts] = await Promise.all([
    loadDraftAttachments(userId, rows.map(row => row.id), supabase),
    mapOwnedDraftRows(userId, rows),
    sentIds.length ? supabase.from("email_send_attempts").select("draft_id,completed_at")
      .eq("user_id", userId).eq("status", "succeeded").in("draft_id", sentIds)
      .order("completed_at", { ascending: false }) : Promise.resolve({ data: [], error: null }),
  ]);
  if (attempts.error) throw new Error(attempts.error.message);
  const sentTimes = new Map<string, string>();
  for (const attempt of attempts.data ?? []) {
    if (attempt.completed_at && !sentTimes.has(attempt.draft_id)) sentTimes.set(attempt.draft_id, attempt.completed_at);
  }
  const items = mapped.map(item => ({ ...item, attachments: attachmentMap.get(item.id) ?? item.attachments, sentAt: sentTimes.get(item.id) }));
  if (mailbox !== "sent") return items;
  // Mail sent from Gmail, Outlook or another app arrives through mailbox sync.
  // A sync read failure must not hide the user's Albarque sends.
  const external = await listMailboxSentMessages(userId, rows.map(row => ({ ...row, sentAt: sentTimes.get(row.id) })), supabase).catch(error => {
    console.error("[mailbox-sent] could not load provider-synced sent mail:", error instanceof Error ? error.message : String(error));
    return [];
  });
  const sentTime = (item: PendingEmailDraft) => Date.parse(item.sentAt ?? item.updatedAt) || 0;
  return [...items, ...external].sort((left, right) => sentTime(right) - sentTime(left));
}

export async function getEmailComposeContext(input: {
  userId: string;
  query?: string;
  accountId?: string;
  emails?: string[];
  recipientLookup?: "prefetch" | "search";
  signatureOnly?: boolean;
}): Promise<{ signature: EmailDraftSignature; recipients: EmailRecipientSuggestion[] }> {
  const supabase = createSupabaseAdmin();
  const query = input.query?.trim().toLocaleLowerCase() ?? "";
  const requestedEmails = new Set(
    (input.emails ?? []).map((email) => normalizeAddress(extractEmailAddress(email))).filter((email): email is string => Boolean(email))
  );
  const context = Promise.all([
    getWorkspaceForUser(input.userId, supabase),
    input.accountId ? connectorForAccount(input.userId,input.accountId) : process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" ? Promise.resolve(null) : getFirstConfiguredConnector(input.userId),
  ]);
  if (input.signatureOnly) {
    const [workspace, connector] = await context;
    const signature = normalizeEmailDraftSignature(await resolveEmailDraftingPreferences(input.userId, workspace, connector, supabase));
    return { signature, recipients: [] };
  }
  const [[workspace, connector], contactsResult, participantsResult, draftsResult, routeResult] = await Promise.all([
    context,
    supabase.from("workspace_contacts").select("email,label,updated_at").eq("user_id", input.userId).not("email", "is", null).order("updated_at", { ascending: false }).limit(120),
    supabase.from("email_message_participants").select("email,email_normalized,display_name,created_at").eq("user_id", input.userId).order("created_at", { ascending: false }).limit(500),
    supabase.from("email_drafts").select("to_email,to_emails,cc_emails,bcc_emails,updated_at").eq("user_id", input.userId).neq("state", "rejected").order("updated_at", { ascending: false }).limit(300),
    supabase.from("email_routes").select("agent_email").eq("user_id", input.userId).maybeSingle()
  ]);
  for (const result of [contactsResult, participantsResult, draftsResult, routeResult]) {
    if (result.error) throw new Error(result.error.message);
  }

  const signature = input.recipientLookup
    ? normalizeEmailDraftSignature(undefined)
    : normalizeEmailDraftSignature(await resolveEmailDraftingPreferences(input.userId, workspace, connector, supabase));
  const excluded = new Set(
    [connector?.from_email, routeResult.data?.agent_email]
      .map((email) => normalizeAddress(email))
      .filter((email): email is string => Boolean(email))
  );
  const candidates = new Map<string, { email: string; displayName?: string; contactName?: string; lastUsedAt?: string; uses: number }>();
  const add = (rawEmail: string | null | undefined, displayName?: string | null, lastUsedAt?: string | null, source: "contact" | "history" | "draft" = "history") => {
    const email = normalizeAddress(extractEmailAddress(rawEmail ?? ""));
    if (!email || !email.includes("@") || excluded.has(email) || isAlbarqueRouteAddress(email)) return;
    const current = candidates.get(email) ?? { email, uses: 0 };
    const name = displayName?.trim().slice(0, 160);
    if (source === "contact" && name) current.contactName = name;
    if (!current.displayName && name) current.displayName = name;
    if (lastUsedAt && (!current.lastUsedAt || lastUsedAt > current.lastUsedAt)) current.lastUsedAt = lastUsedAt;
    current.uses += 1;
    candidates.set(email, current);
  };

  for (const contact of (contactsResult.data ?? []) as Array<{ email?: string | null; label?: string | null; updated_at?: string | null }>) add(contact.email, contact.label, contact.updated_at, "contact");
  for (const contact of workspace.contacts ?? []) for (const email of contactEmails(contact)) add(email, contact.label, contact.updatedAt, "contact");
  for (const participant of (participantsResult.data ?? []) as Array<{ email?: string | null; email_normalized?: string | null; display_name?: string | null; created_at?: string | null }>) add(participant.email_normalized ?? participant.email, participant.display_name, participant.created_at, "history");
  for (const draft of (draftsResult.data ?? []) as Array<{ to_email?: string | null; to_emails?: string[] | null; cc_emails?: string[] | null; bcc_emails?: string[] | null; updated_at?: string | null }>) {
    for (const email of [...(draft.to_emails?.length ? draft.to_emails : [draft.to_email]), ...(draft.cc_emails ?? []), ...(draft.bcc_emails ?? [])]) add(email, undefined, draft.updated_at, "draft");
  }

  const recipients = Array.from(candidates.values())
    .map((candidate) => ({ ...candidate, displayName: candidate.contactName ?? candidate.displayName }))
    .filter((candidate) => !requestedEmails.size || requestedEmails.has(candidate.email))
    .filter((candidate) => !query || candidate.email.includes(query) || candidate.displayName?.toLocaleLowerCase().includes(query))
    .sort((left, right) => {
      const rank = (candidate: typeof left) => {
        if (!query) return 4;
        const name = candidate.displayName?.toLocaleLowerCase() ?? "";
        if (name.startsWith(query)) return 0;
        if (candidate.email.startsWith(query)) return 1;
        if (name.includes(query)) return 2;
        return 3;
      };
      return rank(left) - rank(right)
        || (right.uses - left.uses)
        || String(right.lastUsedAt ?? "").localeCompare(String(left.lastUsedAt ?? ""))
        || left.email.localeCompare(right.email);
    })
    .slice(0, input.recipientLookup === "prefetch" ? 120 : 8)
    .map(({ email, displayName, lastUsedAt }) => ({ email, ...(displayName ? { displayName } : {}), ...(lastUsedAt ? { lastUsedAt } : {}) }));
  return { signature, recipients };
}

/** Owner-scoped read for reopening a chat-created standalone draft. */
export async function getStandaloneEmailDraft(userId: string, draftId: string): Promise<PendingEmailDraft | null> {
  const db = createSupabaseAdmin();
  const { data, error } = await db.from("email_drafts").select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .eq("user_id", userId).eq("id", draftId).eq("draft_kind", "new").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const attachments = await loadDraftAttachments(userId, [draftId], db);
  return mapOwnedDraftRow(userId, data as EmailDraftRow, attachments.get(draftId) ?? []);
}

export async function getEmailDraftSnapshot(userId: string, draftId: string): Promise<PendingEmailDraft | null> {
  const db = createSupabaseAdmin();
  const { data, error } = await db.from("email_drafts").select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)").eq("user_id", userId).eq("id", draftId).maybeSingle();
  if (error) throw new Error("Could not read draft.");
  if (!data) return null;
  const attachments = await loadDraftAttachments(userId, [draftId], db);
  return mapOwnedDraftRow(userId, data as EmailDraftRow, attachments.get(draftId) ?? []);
}
async function rememberNativeAlias(userId:string,accountId:string,email:string) {
  const {error} = await createSupabaseAdmin().from("email_account_verified_reply_aliases").upsert(
    {user_id:userId,account_id:accountId,email:email.toLowerCase()},
    {onConflict:"user_id,account_id,email",ignoreDuplicates:true}
  );
  if (error) throw new EmailServiceConflictError("Unable to bind this verified Gmail alias.");
}
export async function createStandaloneEmailDraft(input: {
  clientDraftId?: string;
  smtpIdentityId?: string;
  userId: string;
  accountId?: string;
  fromEmail?: string;
  toEmail?: string;
  toEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  subject?: string;
  body?: string;
  highPriority?: boolean;
  composeSignature?: EmailDraftSignature;
  outreachCandidateId?: string;
  outreachOpportunityId?: string | null;
}): Promise<PendingEmailDraft> {
  const supabase = createSupabaseAdmin();
  validateHighPriority(input.highPriority);
  if (input.clientDraftId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.clientDraftId)) throw new EmailServiceConflictError("Invalid draft request ID.");
  const smtp = await bindSmtpDraftSender(input.userId, input.smtpIdentityId, input.accountId || null, input.fromEmail ?? "");
  if(process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" && !input.accountId && !smtp) throw new EmailServiceConflictError("Select a sending account before composing mail.");
  const connector = input.accountId ? await connectorForAccount(input.userId,input.accountId) : smtp ? {provider:"imap" as const,from_email:smtp.fromEmail} : await getFirstConfiguredConnector(input.userId);
  if (!connector) throw new EmailServiceConfigError("Connect an email account before composing mail.");
  const fromEmail = smtp ? String(smtp.fromEmail) : input.fromEmail === undefined ? connector.from_email : input.accountId
    ? await requireMailSender(await loadMailAccount(input.userId, input.accountId), input.fromEmail)
    : input.fromEmail.toLowerCase() === connector.from_email.toLowerCase() ? connector.from_email
    : (() => { throw new EmailServiceConflictError("Select a connected Gmail account to use an alias."); })();
  if (!smtp && input.accountId && fromEmail.toLowerCase() !== connector.from_email.toLowerCase()) await rememberNativeAlias(input.userId,input.accountId,fromEmail);
  const defaultSignature = smtp?.signature ?? input.composeSignature ?? (input.accountId ? normalizeEmailDraftSignature(await resolveEmailDraftingPreferences(input.userId, await getWorkspaceForUser(input.userId, supabase), connector, supabase)) : undefined);
  const now = new Date().toISOString();
  const toEmails = normalizeEmailList(input.toEmails ?? (input.toEmail ? [input.toEmail] : []));
  const { data, error } = await supabase
    .from("email_drafts")
    .insert({
      ...smtp?.columns,
      ...(input.clientDraftId ? { id: input.clientDraftId } : {}),
      user_id: input.userId,
      message_id: null,
      ...(input.accountId ? {account_id:input.accountId} : {}),
      provider: connector.provider,
      draft_kind: "new",
      to_email: toEmails[0] ?? "",
      to_emails: toEmails,
      cc_emails: normalizeEmailList(input.ccEmails ?? []),
      bcc_emails: normalizeEmailList(input.bccEmails ?? []),
      reply_mode: "sender_only",
      from_email: fromEmail,
      subject: input.subject?.trim() ?? "",
      high_priority: input.highPriority ?? false,
      summary: "New email",
      suggested_reply: await encryptForUser(input.userId, input.body ?? "", supabase),
      compose_signature: defaultSignature ? normalizeEmailDraftSignature(defaultSignature) : null,
      outreach_candidate_id: input.outreachCandidateId ?? null,
      outreach_opportunity_id: input.outreachOpportunityId ?? null,
      action_items: ["Review and send the composed email."],
      state: inboundDraftState,
      last_error: null,
      sent_message_id: null,
      send_method: null,
      updated_at: now
    })
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .single();
  if (error?.code === "23505" && input.clientDraftId) {
    const existing = await getStandaloneEmailDraft(input.userId, input.clientDraftId);
    const same = existing && existing.smtpIdentityId === input.smtpIdentityId && existing.state === "draft" && existing.suggestedReply === (input.body ?? "")
      && existing.subject === (input.subject?.trim() ?? "")
      && Boolean(existing.highPriority) === (input.highPriority ?? false)
      && (!input.composeSignature || JSON.stringify(existing.composeSignature) === JSON.stringify(normalizeEmailDraftSignature(input.composeSignature)))
      && (!input.accountId || existing.accountId === input.accountId)
      && (existing.senderEmail ?? existing.fromEmail).toLowerCase() === fromEmail.toLowerCase()
      && JSON.stringify(existing.toEmails ?? []) === JSON.stringify(toEmails)
      && JSON.stringify(existing.ccEmails ?? []) === JSON.stringify(normalizeEmailList(input.ccEmails ?? []))
      && JSON.stringify(existing.bccEmails ?? []) === JSON.stringify(normalizeEmailList(input.bccEmails ?? []));
    if (same) return existing;
    throw new EmailServiceConflictError("This draft already exists or has changed. Open Inbox drafts to review it before saving again.");
  }
  if (error || !data) throw new Error(error?.message ?? "Could not create email draft.");
  return mapOwnedDraftRow(input.userId, data as EmailDraftRow, []);
}

type EmailDraftUpdateInput = string | {
  smtpIdentityId?: string;
  highPriority?: boolean;
  accountId?: string;
  fromEmail?: string;
  suggestedReply?: string;
  recipientName?: string;
  recipientLanguage?: string;
  toEmail?: string;
  toEmails?: string[];
  subject?: string;
  replyMode?: "reply_all" | "sender_only" | "custom";
  ccEmails?: string[];
  bccEmails?: string[];
  composeSignature?: EmailDraftSignature;
  expectedUpdatedAt?: string;
};

export async function updateEmailDraft(userId: string, draftId: string, input: EmailDraftUpdateInput) {
  const supabase = createSupabaseAdmin();
  const { data: draft, error: draftError } = await supabase
    .from("email_drafts")
    .select("id,state,draft_kind,revision_count,suggested_reply,to_email,to_emails,reply_language,updated_at,account_id,smtp_identity_id,from_email,provider,forward_html_body")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();

  if (draftError) {
    throw new Error(draftError.message);
  }
  if (!draft) {
    throw new EmailServiceNotFoundError("Draft not found.");
  }
  if (!isEditableDraftState((draft as EmailDraftStateRow).state)) {
    throw new EmailServiceConflictError(`Draft is ${(draft as EmailDraftStateRow).state} and cannot be edited.`);
  }

  let normalizedInput = typeof input === "string" ? { suggestedReply: input } : input;
  validateHighPriority(normalizedInput.highPriority);
  if ((normalizedInput.smtpIdentityId !== undefined && normalizedInput.smtpIdentityId !== draft.smtp_identity_id) ||
      (draft.smtp_identity_id && normalizedInput.fromEmail !== undefined && normalizedInput.fromEmail.toLowerCase() !== draft.from_email.toLowerCase())) {
    throw new EmailServiceConflictError("This draft is bound to its original sending identity.");
  }
  const bindingAccount = Boolean(normalizedInput.accountId && !draft.account_id);
  if (normalizedInput.accountId && normalizedInput.accountId !== draft.account_id) {
    if (draft.account_id) throw new EmailServiceConflictError("Draft sending identity cannot be changed. Create a new draft.");
    const account = await loadMailAccount(userId, normalizedInput.accountId);
    if (account.status !== "connected" || account.enabled === false) throw new EmailServiceConflictError("Connect and enable this email account before sending.");
    if (account.email.toLowerCase() !== String(draft.from_email).toLowerCase() || account.provider !== draft.provider) {
      throw new EmailServiceConflictError("Select the original sending address and provider for this draft.");
    }
  }
  let fromEmail: string | undefined;
  if (normalizedInput.fromEmail !== undefined && normalizedInput.fromEmail !== draft.from_email) {
    if (draft.draft_kind !== "new") throw new EmailServiceConflictError("The sender of this reply or forward is fixed to its original identity.");
    const boundAccountId = draft.account_id ?? normalizedInput.accountId;
    if (!boundAccountId) throw new EmailServiceConflictError("Select a connected Gmail account to use an alias.");
    const account = await loadMailAccount(userId, boundAccountId);
    fromEmail = await requireMailSender(account, normalizedInput.fromEmail);
    if (fromEmail.toLowerCase() !== account.email.toLowerCase()) await rememberNativeAlias(userId,boundAccountId,fromEmail);
  }
  const decryptedDraftReply = await decryptForUser(userId, String((draft as { suggested_reply?: string | null }).suggested_reply ?? ""), supabase);
  const recipientName = typeof normalizedInput.recipientName === "string" ? normalizedInput.recipientName.trim() : "";
  if (recipientName) {
    const currentBody = decryptedDraftReply;
    const language =
      normalizeEmailLanguage(normalizedInput.recipientLanguage) ||
      normalizeEmailLanguage((draft as { reply_language?: string | null }).reply_language) ||
      "en";
    const workspace = await getWorkspaceForUser(userId, supabase);
    const preferences = await resolveEmailDraftingPreferences(userId, workspace, draft.account_id ? await connectorForAccount(userId, String(draft.account_id)) : undefined, supabase);
    normalizedInput = { ...normalizedInput, suggestedReply: replaceReplyGreetingName(currentBody, recipientName, preferences, language) };
    const contactEmail = normalizeEmailList(
      (draft as { to_emails?: string[] | null }).to_emails?.length
        ? (draft as { to_emails: string[] }).to_emails
        : [(draft as { to_email?: string | null }).to_email ?? ""]
    )[0];
    if (contactEmail) {
      await rememberRecipientContactName(userId, contactEmail, recipientName, language);
    }
  }
  const checkedRecipients = (value: unknown, label: string) => {
    try { return validateRecipientAddresses(value, label); }
    catch (error) { throw new EmailServiceConflictError(error instanceof Error ? error.message : "Invalid email recipients."); }
  };
  const toEmails = normalizedInput.toEmails !== undefined
    ? checkedRecipients(normalizedInput.toEmails, "To")
    : normalizedInput.toEmail !== undefined ? checkedRecipients([normalizedInput.toEmail], "To") : undefined;
  const ccEmails = normalizedInput.ccEmails !== undefined ? checkedRecipients(normalizedInput.ccEmails, "Cc") : undefined;
  const bccEmails = normalizedInput.bccEmails !== undefined ? checkedRecipients(normalizedInput.bccEmails, "Bcc") : undefined;
  if (normalizedInput.replyMode && !["reply_all", "sender_only", "custom"].includes(normalizedInput.replyMode)) throw new EmailServiceConflictError("Invalid reply recipient mode.");
  const bodyEdited = normalizedInput.suggestedReply !== undefined || normalizedInput.composeSignature !== undefined;
  const recipientsEdited = toEmails !== undefined || ccEmails !== undefined || bccEmails !== undefined || normalizedInput.replyMode !== undefined;
  if (normalizedInput.expectedUpdatedAt && (draft as { updated_at?: string }).updated_at !== normalizedInput.expectedUpdatedAt) throw new EmailServiceConflictError("Draft changed. Refresh and review before saving.");
  const forwardHtmlBody = draft.draft_kind === "forward" && draft.forward_html_body && normalizedInput.suggestedReply !== undefined
    ? updateForwardNoteHtml(draft.forward_html_body, decryptedDraftReply, normalizedInput.suggestedReply)
    : undefined;
  const draftUpdate = normalizedInput.suggestedReply !== undefined ? saveDraftUpdate(normalizedInput.suggestedReply) : undefined;
  const updatePayload = {
    ...(forwardHtmlBody !== undefined ? { forward_html_body: forwardHtmlBody } : {}),
    ...(bindingAccount ? { account_id: normalizedInput.accountId } : {}),
    ...(fromEmail !== undefined ? { from_email: fromEmail } : {}),
    ...(draftUpdate ? { ...draftUpdate, suggested_reply: await encryptForUser(userId, draftUpdate.suggested_reply, supabase) } : {}),
    ...(toEmails !== undefined ? { to_email: toEmails[0] ?? "", to_emails: toEmails } : {}),
    ...(normalizedInput.subject !== undefined ? { subject: normalizedInput.subject.trim() } : {}),
    ...(normalizedInput.replyMode ? { reply_mode: normalizedInput.replyMode } : {}),
    ...(ccEmails !== undefined ? { cc_emails: ccEmails } : {}),
    ...(bccEmails !== undefined ? { bcc_emails: bccEmails } : {}),
    ...(normalizedInput.highPriority !== undefined ? { high_priority: normalizedInput.highPriority } : {}),
    ...(normalizedInput.composeSignature !== undefined ? { compose_signature: normalizeEmailDraftSignature(normalizedInput.composeSignature) } : {}),
    ...(bodyEdited || recipientsEdited ? { state: "draft", revision_count: ((draft as { revision_count?: number | null }).revision_count ?? 0) + 1, stale_reason: null, stale_at: null } : {}),
    updated_at: new Date().toISOString()
  };

  let updateQuery = supabase.from("email_drafts").update(updatePayload).eq("user_id", userId).eq("id", draftId);
  if (bindingAccount) updateQuery = updateQuery.is("account_id", null).eq("updated_at", draft.updated_at);
  if (normalizedInput.expectedUpdatedAt) updateQuery = updateQuery.eq("updated_at", normalizedInput.expectedUpdatedAt);
  const { data: updated, error } = await updateQuery
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .single();

  if (error || !updated) {
    if ((normalizedInput.expectedUpdatedAt || bindingAccount) && (!updated || error?.code === "PGRST116")) throw new EmailServiceConflictError("Draft changed. Refresh and review before saving.");
    throw new Error(error?.message ?? "Could not update draft.");
  }

  if (bodyEdited || recipientsEdited) {
    const row = updated as { id: string; subject: string; suggested_reply: string; summary: string; action_items: string[]; revision_count: number };
    const plainSuggestedReply = await decryptForUser(userId, row.suggested_reply ?? "", supabase);
    await appendEmailDraftRevision(supabase, { ...row, suggested_reply: plainSuggestedReply, user_id: userId }, row.revision_count, "manual_revise");
  }
  const attachments = await loadDraftAttachments(userId, [draftId], supabase);
  return mapOwnedDraftRow(userId, updated as EmailDraftRow, attachments.get(draftId));
}

/**
 * Refuses, before anything is claimed or queued, a draft whose sending account
 * is an Outlook account connected read-only. A draft that sends through an
 * independent SMTP identity does not use the account's own sending.
 */
export async function assertEmailDraftAccountCanSend(userId: string, draftId: string) {
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL !== "true") return;
  const { data, error } = await createSupabaseAdmin().from("email_drafts")
    .select("account_id,smtp_identity_id").eq("id", draftId).eq("user_id", userId).maybeSingle();
  if (error || !data?.account_id || data.smtp_identity_id) return;
  const account = await loadMailAccount(userId, data.account_id).catch(() => null);
  if (account && mailAccountReadOnly(account)) throw new EmailServiceConflictError(new MailAccountReadOnlyError().message);
}

async function assertStandaloneEmailDraftReadyToSend(userId: string, draftId: string) {
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("email_drafts")
    .select("to_email, to_emails, subject, draft_kind, account_id,smtp_identity_id,smtp_profile_revision,from_email")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new EmailServiceNotFoundError("Draft not found.");
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" && !data.account_id && !data.smtp_identity_id) {
    throw new EmailServiceConflictError("Select the original sending account for this draft before sending.");
  }
  if (data.smtp_identity_id) await authorizedSmtpSender(userId,data.smtp_identity_id,data.account_id ?? null,data.from_email,data.smtp_profile_revision);
  if (data.draft_kind !== "new") return data.smtp_identity_id as string | null;
  if (!normalizeEmailList(data.to_emails?.length ? data.to_emails : [data.to_email]).length) throw new EmailServiceConflictError("A recipient is required before sending.");
  if (!String(data.subject ?? "").trim()) throw new EmailServiceConflictError("A subject is required before sending.");
  return data.smtp_identity_id as string | null;
}

const MAX_OUTBOUND_DRAFT_ATTACHMENT_BYTES = 25 * 1024 * 1024;

function draftUploadPrefix(userId: string, draftId: string) {
  return `${userId}/drafts/${draftId}/`;
}

export async function uploadEmailDraftAttachment(input: {
  userId: string;
  draftId: string;
  filename: string;
  contentType: string;
  bytes: Buffer;
}): Promise<EmailAttachmentSummary> {
  if (!input.filename.trim() || input.bytes.length === 0) throw new EmailServiceConflictError("Choose a non-empty attachment.");
  const supabase = createSupabaseAdmin();
  const { data: draft, error: draftError } = await supabase
    .from("email_drafts")
    .select("id,state")
    .eq("user_id", input.userId)
    .eq("id", input.draftId)
    .maybeSingle();
  if (draftError) throw new Error(draftError.message);
  if (!draft) throw new EmailServiceNotFoundError("Email draft not found.");
  if (!isEditableDraftState(draft.state as EmailDraftState)) throw new EmailServiceConflictError("This draft can no longer accept attachments.");
  const { data: existing, error: existingError } = await supabase
    .from("email_draft_attachments")
    .select("size_bytes")
    .eq("user_id", input.userId)
    .eq("draft_id", input.draftId);
  if (existingError) throw new Error(existingError.message);
  const total = (existing ?? []).reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0) + input.bytes.length;
  if (total > MAX_OUTBOUND_DRAFT_ATTACHMENT_BYTES) {
    throw new EmailServiceConflictError("Attachments cannot exceed 25 MB per email.");
  }
  const filename = input.filename.trim().replace(/[\\/]/g, "_");
  const storagePath = `${draftUploadPrefix(input.userId, input.draftId)}${randomUUID()}`;
  const bucket = "email-attachments";
  const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, input.bytes, {
    contentType: input.contentType || "application/octet-stream",
    upsert: false
  });
  if (uploadError) throw new Error(uploadError.message);
  const { data: inserted, error: insertError } = await supabase
    .from("email_draft_attachments")
    .insert({ user_id: input.userId, draft_id: input.draftId, filename, content_type: input.contentType || "application/octet-stream", size_bytes: input.bytes.length, storage_bucket: bucket, storage_path: storagePath })
    .select("id,filename,content_type,size_bytes")
    .single();
  if (insertError || !inserted) {
    await supabase.storage.from(bucket).remove([storagePath]);
    throw new Error(insertError?.message ?? "Could not save attachment.");
  }
  return { id: inserted.id, filename: inserted.filename, contentType: inserted.content_type, size: inserted.size_bytes ?? undefined };
}

export async function removeEmailDraftAttachment(userId: string, draftId: string, attachmentId: string) {
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("email_draft_attachments")
    .select("id,storage_bucket,storage_path,email_drafts!inner(state)")
    .eq("user_id", userId)
    .eq("draft_id", draftId)
    .eq("id", attachmentId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new EmailServiceNotFoundError("Attachment not found.");
  const ownerDraft = (data as { email_drafts?: { state?: EmailDraftState } }).email_drafts;
  if (!ownerDraft?.state || !isEditableDraftState(ownerDraft.state)) {
    throw new EmailServiceConflictError("This draft can no longer change attachments.");
  }
  if (!data.storage_path.startsWith(draftUploadPrefix(userId, draftId))) {
    throw new EmailServiceConflictError("Original attachments are included with the forwarded message.");
  }
  const { error: deleteError } = await supabase.from("email_draft_attachments").delete().eq("id", attachmentId).eq("user_id", userId);
  if (deleteError) throw new Error(deleteError.message);
  await supabase.storage.from(data.storage_bucket).remove([data.storage_path]);
}

async function loadManualReplySource(userId: string, messageId: string, supabase = createSupabaseAdmin()) {
  const { data: message, error } = await supabase
    .from("email_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!message) throw new EmailServiceNotFoundError("Email message not found.");

  const row = message as EmailMessageRow;
  assertReceivingAccountKnown(row);
  return row;
}

async function resolveManualReplySenders(userId: string, row: EmailMessageRow, primary: string | null): Promise<ReplySenderSuggestion> {
  const primaryOnly = { fromEmail: primary, senders: primary ? [primary] : [] };
  if (!row.account_id || !primary) return primaryOnly;
  const account = await loadMailAccount(userId, row.account_id);
  if (account.status !== "connected" || account.enabled === false) {
    throw new EmailServiceConflictError("Connect and enable the receiving mailbox before replying.");
  }
  if (process.env.ALBARQUE_INDEPENDENT_SMTP === "true") {
    const { smtpSettings } = await import("./independent-smtp");
    const settings = await smtpSettings(userId);
    const native = [{email: primary, displayName: "", isPrimary: true, isDefault: false, verified: true}];
    let aliasDiscoveryFailed = false;
    if (account.provider === "gmail" && account.transport === "gmail_api") {
      try { native.splice(0, native.length, ...await gmailMailSenders(account)); }
      catch { aliasDiscoveryFailed = true; }
    }
    const choices = mergeSmtpSenderOptions(account.id, native, settings.identities, settings.profiles);
    const recipients = row.direction === "outgoing" ? [row.sender] :
      [...(row.recipients ?? []), ...(row.cc ?? []), ...(row.bcc ?? []), ...(row.original_recipient_hints ?? [])];
    return suggestReplySender(primary, choices, normalizeEmailList(recipients), aliasDiscoveryFailed);
  }
  if (account.provider !== "gmail" || account.transport !== "gmail_api") return primaryOnly;

  const senders = (await gmailMailSenders(account)).filter(sender => sender.verified);
  const recipients = normalizeEmailList([...(row.recipients ?? []), ...(row.cc ?? []), ...(row.bcc ?? [])]);
  const originalAddresses = row.direction === "outgoing" ? normalizeEmailList([row.sender]) : recipients;
  const matched = originalAddresses.find(email => senders.some(sender => sender.email === email));
  return { fromEmail: matched ?? primary, senders: senders.map(sender => sender.email) };
}

export async function getManualReplySender(userId: string, messageId: string): Promise<ReplySenderSuggestion> {
  const row = await loadManualReplySource(userId, messageId);
  const connector = row.account_id
    ? await connectorForAccount(userId, row.account_id)
    : await getFirstConfiguredConnectorForUser(userId);
  const primary = connector?.from_email ?? null;
  try {
    return await resolveManualReplySenders(userId, row, primary);
  } catch {
    return {
      fromEmail: null,
      senders: primary ? [primary] : [],
      warning: "Could not verify aliases. Choose the mailbox address explicitly or retry.",
    };
  }
}

export async function savePendingEmailDraftFromManual(input: {
  userId: string;
  messageId: string;
  suggestedReply: string;
  subject?: string;
  toEmail?: string;
  toEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  replyMode?: "reply_all" | "sender_only" | "custom";
  composeSignature?: EmailDraftSignature;
  expectedFromEmail?: string;
  smtpIdentityId?: string;
  fromEmail?: string;
  connectorFromEmail?: string;
  provider?: EmailProvider;
}): Promise<PendingEmailDraft> {
  const supabase = createSupabaseAdmin();
  const messageRow = await loadManualReplySource(input.userId, input.messageId, supabase);
  const now = new Date().toISOString();
  const sourceConnector = messageRow.account_id ? await connectorForAccount(input.userId, messageRow.account_id) : null;
  // An account-bound reply must never consult the ambiguous legacy default.
  const legacyConnector = !messageRow.account_id && !input.connectorFromEmail
    ? await getFirstConfiguredConnectorForUser(input.userId)
    : null;
  const primary = sourceConnector?.from_email ?? input.connectorFromEmail ?? legacyConnector?.from_email ?? extractEmailAddress(messageRow.sender);
  let smtp = await bindSmtpDraftSender(input.userId, input.smtpIdentityId, messageRow.account_id ?? null, input.fromEmail ?? "");
  let fromEmail = smtp ? String(smtp.fromEmail) : primary;
  let selfEmails = [primary];
  if (messageRow.account_id && sourceConnector) {
    if (smtp) {
      selfEmails = [primary,fromEmail];
    } else if (input.fromEmail !== undefined) {
      fromEmail = await requireMailSender(await loadMailAccount(input.userId, messageRow.account_id), input.fromEmail);
    } else if (input.expectedFromEmail === undefined) {
      const defaults = await resolveManualReplySenders(input.userId, messageRow, primary);
      if (!defaults.fromEmail) throw new EmailServiceConflictError("Choose a verified sender for this reply.");
      fromEmail = defaults.fromEmail;
      if ("smtpIdentityId" in defaults && typeof defaults.smtpIdentityId === "string") smtp = await bindSmtpDraftSender(input.userId, defaults.smtpIdentityId, messageRow.account_id, fromEmail);
      selfEmails = defaults.senders;
    }
    if (!smtp && normalizeAddress(fromEmail) !== normalizeAddress(primary)) {
      await rememberNativeAlias(input.userId,messageRow.account_id,fromEmail);
    }
  } else if (input.fromEmail !== undefined && normalizeAddress(input.fromEmail) !== normalizeAddress(primary)) {
    throw new EmailServiceConflictError("Choose the configured sending address for this mailbox.");
  }
  if (input.expectedFromEmail && normalizeAddress(input.expectedFromEmail) !== normalizeAddress(fromEmail)) {
    throw new EmailServiceConflictError("The sending address changed. Close and reopen the reply before sending.");
  }
  const replyMode = input.replyMode === "sender_only" || input.replyMode === "custom" ? input.replyMode : "reply_all";
  const defaultRecipients = draftRecipientsForMessage(messageRow, { from_email: fromEmail }, replyMode, selfEmails);
  const toEmails = normalizeEmailList(
    input.toEmails ?? (input.toEmail ? [input.toEmail] : [defaultRecipients.toEmail]),
  ).filter((email) => !isAlbarqueRouteAddress(email));
  if (!toEmails.length && fromEmail) toEmails.push(fromEmail);
  const toEmail = toEmails[0] ?? "";
  const recipientExclusions = new Set(
    [...toEmails, normalizeAddress(fromEmail), ...selfEmails.map(normalizeAddress)].filter((email): email is string => Boolean(email))
  );
  const ccEmails = (input.ccEmails === undefined ? defaultRecipients.ccEmails : normalizeEmailList(input.ccEmails))
    .filter((email) => !recipientExclusions.has(normalizeAddress(email) ?? "") && !isAlbarqueRouteAddress(email));
  const bccEmails = normalizeEmailList(input.bccEmails ?? [])
    .filter((email) => !recipientExclusions.has(normalizeAddress(email) ?? "") && !ccEmails.includes(email) && !isAlbarqueRouteAddress(email));
  const provider = sourceConnector?.provider ?? input.provider ?? legacyConnector?.provider ?? "gmail";
  const defaultSignature = smtp?.signature ?? input.composeSignature ?? (sourceConnector ? normalizeEmailDraftSignature(await resolveEmailDraftingPreferences(input.userId, await getWorkspaceForUser(input.userId, supabase), sourceConnector, supabase)) : undefined);
  const subject = replySubjectForEmail(input.subject ?? messageRow.subject);

  const draftPayload = {
    ...smtp?.columns,
    ...(messageRow.account_id ? { account_id: messageRow.account_id } : {}),
    provider,
    draft_kind: "reply",
    to_email: toEmail,
    to_emails: toEmails,
    cc_emails: ccEmails,
    bcc_emails: bccEmails,
    reply_mode: replyMode,
    from_email: fromEmail,
    subject,
    summary: messageRow.triage_summary || "Manual reply",
    suggested_reply: await encryptForUser(input.userId, input.suggestedReply, supabase),
    compose_signature: defaultSignature ? normalizeEmailDraftSignature(defaultSignature) : null,
    action_items: ["Review and send the manual reply."],
    state: inboundDraftState,
    last_error: null,
    sent_message_id: null,
    send_method: null,
    updated_at: now
  };

  const { data: existingDraft, error: existingDraftError } = await supabase
    .from("email_drafts")
    .select("id,state,smtp_identity_id,smtp_profile_revision")
    .eq("user_id", input.userId)
    .eq("message_id", input.messageId)
    .eq("draft_kind", "reply")
    .in("state", activeDraftStates)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingDraftError) throw new Error(existingDraftError.message);

  if (existingDraft?.id) {
    assertSameSmtpDraftSender(existingDraft, smtp);
    const existing = existingDraft as EmailDraftStateRow;
    if (!isEditableDraftState(existing.state)) {
      throw new EmailServiceConflictError(`Draft is ${existing.state} and cannot be replaced yet.`);
    }
    const { data: updated, error: updateError } = await supabase
      .from("email_drafts")
      .update(draftPayload)
      .eq("id", existing.id)
      .eq("user_id", input.userId)
      .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
      .single();

    if (updateError || !updated) {
      await recordDraftFailureEvent({
        userId: input.userId,
        messageId: input.messageId,
        draftId: existing.id,
        stage: "draft_manual_write",
        error: updateError ?? new Error("Could not update manual draft.")
      });
      throw new Error(updateError?.message ?? "Could not update manual draft.");
    }

    const attachments = await loadDraftAttachments(input.userId, [existing.id], supabase);
    return mapOwnedDraftRow(input.userId, updated as EmailDraftRow, attachments.get(existing.id));
  }

  const { data: inserted, error: insertError } = await supabase
    .from("email_drafts")
    .insert({
      user_id: input.userId,
      message_id: input.messageId,
      ...draftPayload
    })
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .single();

  if (insertError || !inserted) {
    await recordDraftFailureEvent({
      userId: input.userId,
      messageId: input.messageId,
      stage: "draft_manual_write",
      error: insertError ?? new Error("Could not create manual draft.")
    });
    throw new Error(insertError?.message ?? "Could not create manual draft.");
  }

  return mapOwnedDraftRow(input.userId, inserted as EmailDraftRow);
}

export async function savePendingEmailDraftFromForward(input: {
  userId: string;
  messageId: string;
  toEmail?: string;
  toEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  note?: string;
  smtpIdentityId?: string;
  fromEmail?: string;
  composeSignature?: EmailDraftSignature;
  connectorFromEmail?: string;
  provider?: EmailProvider;
  allowMissingRecipient?: boolean;
  expectedUpdatedAt?: string;
}): Promise<PendingEmailDraft> {
  const toEmails = normalizeEmailList(
    input.toEmails?.length
      ? input.toEmails
      : input.toEmail
        ? [input.toEmail]
        : [],
  ).filter((email) => !isAlbarqueRouteAddress(email));
  if (!toEmails.length && !input.allowMissingRecipient) {
    throw new EmailServiceConflictError("Forward requires a recipient email address.");
  }
  const toEmail = toEmails[0] ?? "";
  const recipientExclusions = new Set(toEmails);
  const ccEmails = normalizeEmailList(input.ccEmails ?? []).filter(
    (email) =>
      !recipientExclusions.has(email) && !isAlbarqueRouteAddress(email),
  );
  const bccEmails = normalizeEmailList(input.bccEmails ?? []).filter(
    (email) =>
      !recipientExclusions.has(email) &&
      !ccEmails.includes(email) &&
      !isAlbarqueRouteAddress(email),
  );

  const supabase = createSupabaseAdmin();
  const { data: message, error: messageError } = await supabase
    .from("email_messages")
    .select("*")
    .eq("user_id", input.userId)
    .eq("id", input.messageId)
    .maybeSingle();

  if (messageError) throw new Error(messageError.message);
  if (!message) throw new EmailServiceNotFoundError("Email message not found.");

  const messageRow = message as EmailMessageRow;
  assertReceivingAccountKnown(messageRow);
  const forwardAttachments = await getForwardDraftAttachments(
    input.userId,
    input.messageId,
    Array.isArray(messageRow.attachment_summaries) ? messageRow.attachment_summaries.length : 0,
    supabase
  );
  const now = new Date().toISOString();
  const sourceConnector = messageRow.account_id ? await connectorForAccount(input.userId,messageRow.account_id) : null;
  const smtp = await bindSmtpDraftSender(input.userId, input.smtpIdentityId, messageRow.account_id ?? null, input.fromEmail ?? "");
  const fromEmail = smtp ? String(smtp.fromEmail) : input.fromEmail && messageRow.account_id ? await requireMailSender(await loadMailAccount(input.userId,messageRow.account_id),input.fromEmail) : sourceConnector?.from_email ?? input.connectorFromEmail ?? (await getFirstConfiguredConnector(input.userId))?.from_email ?? "";
  const defaultSignature = smtp?.signature ?? input.composeSignature ?? (sourceConnector ? normalizeEmailDraftSignature(await resolveEmailDraftingPreferences(input.userId, await getWorkspaceForUser(input.userId, supabase), sourceConnector, supabase)) : undefined);
  if (!smtp && sourceConnector && messageRow.account_id && fromEmail.toLowerCase() !== sourceConnector.from_email.toLowerCase()) await rememberNativeAlias(input.userId,messageRow.account_id,fromEmail);
  const provider = sourceConnector?.provider ?? input.provider ?? messageRow.provider ?? "gmail";
  const subject = messageRow.subject.toLowerCase().startsWith("fwd:")
    ? messageRow.subject
    : `Fwd: ${messageRow.subject || "(no subject)"}`;
  const body = buildForwardDraftBody(messageRow, input.note);
  const forwardHtmlBody = buildForwardDraftHtml(messageRow, input.note, forwardAttachments);

  const draftPayload = {
    ...smtp?.columns,
    provider,
    draft_kind: "forward",
    ...(messageRow.account_id ? { account_id: messageRow.account_id } : {}),
    to_email: toEmail,
    to_emails: toEmails,
    cc_emails: ccEmails,
    bcc_emails: bccEmails,
    reply_mode: "sender_only",
    from_email: fromEmail,
    subject,
    summary: messageRow.triage_summary || "Forward message",
    suggested_reply: await encryptForUser(input.userId, body, supabase),
    forward_html_body: forwardHtmlBody,
    compose_signature: defaultSignature ? normalizeEmailDraftSignature(defaultSignature) : null,
    action_items: ["Forward this email and its available attachments."],
    state: inboundDraftState,
    last_error: null,
    sent_message_id: null,
    send_method: null,
    updated_at: now
  };

  const { data: existingDraft, error: existingDraftError } = await supabase
    .from("email_drafts")
    .select("id,state,updated_at,smtp_identity_id,smtp_profile_revision")
    .eq("user_id", input.userId)
    .eq("message_id", input.messageId)
    .eq("draft_kind", "forward")
    .in("state", activeDraftStates)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingDraftError) throw new Error(existingDraftError.message);
  if (input.expectedUpdatedAt && existingDraft?.updated_at !== input.expectedUpdatedAt) {
    throw new EmailServiceConflictError("Forward draft changed. Refresh and review before saving.");
  }

  if (existingDraft?.id) {
    assertSameSmtpDraftSender(existingDraft, smtp);
    const existing = existingDraft as EmailDraftStateRow;
    if (!isEditableDraftState(existing.state)) {
      throw new EmailServiceConflictError(`Draft is ${existing.state} and cannot be replaced yet.`);
    }
    const { data: updated, error: updateError } = await supabase
      .from("email_drafts")
      .update(draftPayload)
      .eq("id", existing.id)
      .eq("user_id", input.userId)
      .eq("state", existing.state)
      .eq("updated_at", existingDraft.updated_at)
      .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
      .single();

    if (updateError || !updated) {
      if (updateError?.code === "PGRST116" || !updateError) {
        throw new EmailServiceConflictError("Forward draft changed. Refresh and review before saving.");
      }
      throw new Error(updateError.message);
    }

    await upsertForwardDraftAttachments(input.userId, existing.id, forwardAttachments, supabase);
    const attachments = await loadDraftAttachments(input.userId, [existing.id], supabase);
    return mapOwnedDraftRow(input.userId, updated as EmailDraftRow, attachments.get(existing.id));
  }

  const { data: inserted, error: insertError } = await supabase
    .from("email_drafts")
    .insert({
      user_id: input.userId,
      message_id: input.messageId,
      ...draftPayload
    })
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(*)")
    .single();

  if (insertError || !inserted) {
    throw new Error(insertError?.message ?? "Could not create forward draft.");
  }

  const draftId = (inserted as EmailDraftRow).id;
  await upsertForwardDraftAttachments(input.userId, draftId, forwardAttachments, supabase);
  const attachments = await loadDraftAttachments(input.userId, [draftId], supabase);
  return mapOwnedDraftRow(input.userId, inserted as EmailDraftRow, attachments.get(draftId));
}

type ForwardDraftAttachment = Pick<EmailAttachmentRow, "filename" | "content_type" | "size_bytes" | "storage_bucket" | "storage_path"> & {
  storage_path: string;
  sourceContentId?: string;
  contentId?: string;
};

async function getForwardDraftAttachments(
  userId: string,
  messageId: string,
  declaredAttachmentCount: number,
  db: ReturnType<typeof createSupabaseAdmin>
): Promise<ForwardDraftAttachment[]> {
  const { data, error } = await db
    .from("email_attachments")
    .select("filename,content_type,size_bytes,content_id,storage_bucket,storage_path")
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .order("filename", { ascending: true });
  if (error) throw new Error(error.message);

  const attachments = (data ?? []) as Array<Pick<EmailAttachmentRow, "filename" | "content_type" | "size_bytes" | "content_id" | "storage_bucket" | "storage_path">>;
  if (attachments.length < declaredAttachmentCount) {
    throw new EmailServiceConflictError("Cannot forward because Albarque cannot retrieve every original attachment.");
  }
  const unavailable = attachments.filter((attachment) => !attachment.storage_path);
  if (unavailable.length > 0) {
    throw new EmailServiceConflictError(
      `Cannot forward because attachment content is unavailable: ${unavailable.map((attachment) => attachment.filename).join(", ")}.`
    );
  }
  const totalBytes = attachments.reduce((total, attachment) => total + Number(attachment.size_bytes ?? 0), 0);
  if (totalBytes > MAX_OUTBOUND_DRAFT_ATTACHMENT_BYTES) {
    throw new EmailServiceConflictError("Forward attachments cannot exceed 25 MB.");
  }

  return attachments.map((attachment) => ({
    ...attachment,
    sourceContentId: normalizeEmailContentId(attachment.content_id ?? undefined)
  })) as ForwardDraftAttachment[];
}

const FORWARD_HTML_OPEN = '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:14px;line-height:1.5;color:#111827;">';
const FORWARD_HTML_DIVIDER = '<hr style="border:0;border-top:1px solid #d1d5db;margin:16px 0;">';

function renderForwardNoteHtml(note?: string) {
  return note?.trim()
    ? '<p style="margin:0 0 16px 0;">' + escapeForwardHtml(note.trim()).replace(/\r?\n/g, "<br>") + "</p>"
    : "";
}

function updateForwardNoteHtml(html: string, previousBody: string, nextBody: string) {
  const before = splitForwardDraft(previousBody);
  const after = splitForwardDraft(nextBody);
  if (!before || !after || before.original !== after.original || before.note === after.note) return undefined;
  const prefix = FORWARD_HTML_OPEN + renderForwardNoteHtml(before.note);
  if (!html.startsWith(prefix + FORWARD_HTML_DIVIDER)) return undefined;
  return FORWARD_HTML_OPEN + renderForwardNoteHtml(after.note) + html.slice(prefix.length);
}

function buildForwardDraftHtml(message: EmailMessageRow, note: string | undefined, attachments: ForwardDraftAttachment[]) {
  const sourceContentIds = extractForwardInlineContentIds(message.html_body ?? "");
  const forwardInlineImageContentIds: Record<string, string> = {};

  for (const attachment of attachments) {
    const sourceContentId = attachment.sourceContentId;
    if (
      !sourceContentId ||
      !sourceContentIds.has(sourceContentId) ||
      !attachment.content_type.toLowerCase().startsWith("image/") ||
      forwardInlineImageContentIds[sourceContentId]
    ) continue;
    const contentId = "forward-" + randomUUID() + "@albarque.local";
    attachment.contentId = contentId;
    forwardInlineImageContentIds[sourceContentId] = contentId;
  }

  const bodyHtml = sanitizeEmailHtmlBody(message.html_body ?? "", {
    forwardInlineImageContentIds
  }).html;
  if (!bodyHtml) return null;

  const headers = [
    "<strong>From:</strong> " + escapeForwardHtml(message.sender),
    "<strong>Date:</strong> " + escapeForwardHtml(new Date(message.received_at).toLocaleString("en")),
    "<strong>Subject:</strong> " + escapeForwardHtml(message.subject || "(no subject)"),
    "<strong>To:</strong> " + escapeForwardHtml((message.recipients ?? []).join(", ") || "Unknown")
  ].map((line) => '<p style="margin:0 0 4px 0;">' + line + "</p>").join("");

  return FORWARD_HTML_OPEN + renderForwardNoteHtml(note) + FORWARD_HTML_DIVIDER
    + '<div style="margin:0 0 16px 0;">' + headers + "</div>"
    + '<div class="albarque-forwarded-email">' + bodyHtml + "</div></div>";
}

function extractForwardInlineContentIds(html: string) {
  const contentIds = new Set<string>();
  const pattern = /<img\b[^>]*\bsrc\s*=\s*(?:"cid:([^"]*)"|'cid:([^']*)'|cid:([^\s>]+))/gi;
  for (const match of html.matchAll(pattern)) {
    const contentId = normalizeEmailContentId(match[1] ?? match[2] ?? match[3] ?? undefined);
    if (contentId) contentIds.add(contentId);
  }
  return contentIds;
}

function escapeForwardHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char] ?? char));
}

async function upsertForwardDraftAttachments(
  userId: string,
  draftId: string,
  attachments: ForwardDraftAttachment[],
  db: ReturnType<typeof createSupabaseAdmin>
) {
  // The original message owns these objects. Upsert its references without
  // replacing any uploads that belong to the outbound draft.
  if (attachments.length === 0) return;

  const { error: insertError } = await db
    .from("email_draft_attachments")
    .upsert(attachments.map((attachment) => ({
      user_id: userId,
      draft_id: draftId,
      filename: attachment.filename,
      content_type: attachment.content_type,
      size_bytes: attachment.size_bytes ?? null,
      content_id: attachment.contentId ?? null,
      storage_bucket: attachment.storage_bucket,
      storage_path: attachment.storage_path
    })), { onConflict: "user_id,draft_id,storage_path" });
  if (insertError) throw new Error(insertError.message);
}

export async function forwardEmailMessage(input: {
  userId: string;
  messageId: string;
  toEmail?: string;
  toEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  note?: string;
  smtpIdentityId?: string;
  fromEmail?: string;
  composeSignature?: EmailDraftSignature;
  expectedUpdatedAt?: string;
}): Promise<EmailSendResult> {
  const draft = await savePendingEmailDraftFromForward(input);
  return sendEmailDraft(input.userId, draft.id, { expectedUpdatedAt: draft.updatedAt });
}

function replySubjectForEmail(subject?: string | null) {
  const cleanSubject = subject?.trim() || "(no subject)";
  return /^re:/iu.test(cleanSubject) ? cleanSubject : "Re: " + cleanSubject;
}

function buildForwardDraftBody(message: EmailMessageRow, note?: string) {
  const intro = note?.trim() ? `${note.trim()}\n\n` : "";
  const body = normalizeFullEmailBody({ textBody: message.text_body, htmlBody: message.html_body });
  return [
    intro.trimEnd(),
    intro ? "" : undefined,
    "---------- Forwarded message ---------",
    `From: ${message.sender}`,
    `Date: ${new Date(message.received_at).toLocaleString("en")}`,
    `Subject: ${message.subject || "(no subject)"}`,
    `To: ${(message.recipients ?? []).join(", ") || "Unknown"}`,
    "",
    body || message.subject || ""
  ].filter((line): line is string => line !== undefined).join("\n");
}

export async function rejectEmailDraft(userId: string, draftId: string) {
  const supabase = createSupabaseAdmin();
  const { data: draft, error: draftError } = await supabase
    .from("email_drafts")
    .select("id,state,updated_at,draft_kind")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();

  if (draftError) {
    throw new Error(draftError.message);
  }
  if (!draft) {
    throw new EmailServiceNotFoundError("Draft not found.");
  }
  if (!isEditableDraftState((draft as EmailDraftStateRow).state)) {
    throw new EmailServiceConflictError(`Draft is ${(draft as EmailDraftStateRow).state} and cannot be rejected.`);
  }

  if ((draft as { draft_kind?: string }).draft_kind === "reply") {
    const { data: meta, error: metaError } = await supabase
      .from("approval_queue_state")
      .select("updated_at")
      .eq("user_id", userId)
      .eq("kind", "email_reply")
      .eq("item_id", draftId)
      .maybeSingle();
    if (metaError) throw new Error(metaError.message);
    const { data, error } = await supabase.rpc("om_approval_action", {
      p_user_id: userId,
      p_kind: "email_reply",
      p_id: draftId,
      p_expected: (draft as { updated_at: string }).updated_at,
      p_queue_expected: meta?.updated_at ?? null,
      p_action: "dismiss",
    });
    if (error) throw new Error(error.message);
    if (data?.outcome !== "dismissed")
      throw new EmailServiceConflictError("Draft changed. Refresh and retry.");
    return;
  }
  const { data: updated, error } = await supabase
    .from("email_drafts")
    .update(rejectDraftUpdate())
    .eq("user_id", userId)
    .eq("id", draftId)
    .select("id")
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Could not reject draft.");
  }
}

export async function sendEmailDraft(
  userId: string,
  draftId: string,
  options: { afterSend?: "waiting" | "done"; expectedUpdatedAt?: string } = {}
): Promise<EmailSendResult> {
  const startedAt = performance.now();
  const supabase = createSupabaseAdmin();
  let smtpIdentityId: string | null;
  try {
    smtpIdentityId = await assertStandaloneEmailDraftReadyToSend(userId, draftId);
  } catch (error) {
    throw emailSendWorkflowError(error);
  }
  const afterSend = options.afterSend === "done" ? "done" : "waiting";
  let claim: EmailSendClaimRow;
  try {
    claim = await claimEmailDraftSend(userId, draftId, afterSend, supabase, options.expectedUpdatedAt, Boolean(smtpIdentityId));
  } catch (error) {
    throw emailSendWorkflowError(error);
  }
  const claimedAt = performance.now();
  try {
    const to = validateRecipientAddresses(claim.to_emails?.length ? claim.to_emails : claim.to_email ? [claim.to_email] : [], "To");
    if (!to.length) throw new EmailServiceConflictError("A To recipient is required before sending.");
    validateRecipientAddresses(outboundEmailsForClaim(claim, claim.cc_emails), "Cc");
    validateRecipientAddresses(outboundEmailsForClaim(claim, claim.bcc_emails), "Bcc");
  } catch (error) {
    const failure = new EmailServiceConflictError(error instanceof Error ? error.message : "Invalid email recipients.");
    await failClaimedEmailSend(claim, failure, supabase);
    throw failure;
  }
  claim.suggested_reply = await decryptForUser(userId, claim.suggested_reply ?? "", supabase);
  if (hasUnresolvedDraftPlaceholder(claim.suggested_reply ?? "")) {
    const error = new EmailServiceConflictError(
      'This reply still contains an unresolved placeholder such as "Hi [Name],". Fill in the missing recipient name or your decision before sending.'
    );
    await failClaimedEmailSend(claim, error, supabase);
    throw error;
  }
  let connector: EmailConnectorRow | null;
  const {data:accountDraft,error:accountDraftError} = await supabase.from("email_drafts")
    .select("account_id,smtp_identity_id,smtp_profile_revision").eq("id",draftId).eq("user_id",userId).single();
  if(accountDraftError) {await failClaimedEmailSend(claim,new Error("Account lookup failed."),supabase);throw new EmailServiceConflictError("Sending account could not be verified.");}
  let sendingAccount: Awaited<ReturnType<typeof loadMailAccount>> | null = null;
  try {if(accountDraft?.account_id && (accountDraft.smtp_identity_id || process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true"))sendingAccount=await loadMailAccount(userId,accountDraft.account_id);}
  catch(error){await failClaimedEmailSend(claim,error,supabase);throw error;}
  if (sendingAccount?.enabled === false) {
    const error = new EmailServiceConflictError("Enable this email account before sending.");
    await failClaimedEmailSend(claim, error, supabase);
    throw error;
  }
  if (sendingAccount && !accountDraft?.smtp_identity_id && mailAccountReadOnly(sendingAccount)) {
    const error = new EmailServiceConflictError(new MailAccountReadOnlyError().message);
    await failClaimedEmailSend(claim, error, supabase);
    throw error;
  }
  if(sendingAccount && sendingAccount.provider!==claim.provider) {await failClaimedEmailSend(claim,new Error("Account identity mismatch."),supabase);throw new EmailServiceConflictError("Sending identity changed. Review the draft.");}
  try {
    connector = accountDraft?.smtp_identity_id ? {
      user_id:userId,provider:claim.provider,from_email:claim.from_email,smtp_host:"",smtp_port:465,smtp_secure:true,encrypted_smtp_username:null,encrypted_smtp_password:null,status:"configured",last_error:null,updated_at:""
    } : sendingAccount ? await connectorForAccount(userId,sendingAccount.id) : await getConnector(userId, claim.provider);
  } catch (error) {
    await failClaimedEmailSend(claim,error,supabase);
    throw emailSendWorkflowError(error);
  }

  if (!connector) {
    const error = new EmailServiceConfigError(
      `No configured ${claim.provider === "gmail" ? "Gmail" : "Outlook"} sender is available. Reconnect your email in Settings.`
    );
    await failClaimedEmailSend(claim, error, supabase);
    throw error;
  }

  if(!sendingAccount && connector.from_email.toLowerCase()!==claim.from_email.toLowerCase()){
    const error=new EmailServiceConflictError("Sending identity changed. Review this draft with its original account.");
    await failClaimedEmailSend(claim,error,supabase);throw error;
  }
  if (!sendingAccount && !accountDraft?.smtp_identity_id) await assertLegacyMailEnabled(userId, String(connector.provider), supabase, connector.from_email);
  const hasStoredCredentials = sendingAccount || accountDraft?.smtp_identity_id ? true : connector.auth_method === "oauth"
    ? Boolean(connector.encrypted_oauth_refresh_token)
    : Boolean(connector.encrypted_smtp_username && connector.encrypted_smtp_password);
  const sendWithGmailApi = connector.provider === "gmail" && connector.auth_method === "oauth";
  const sendMethod: EmailSendMethod = hasStoredCredentials ? "smtp" : "resend";
  const { workspace, draftPresentation, preferences, attachments } = await (async () => {
    try {
      const [workspace, draftPresentation] = await Promise.all([
        getWorkspaceForUser(userId, supabase),
        getDraftPresentationForClaim(userId, draftId, supabase)
      ]);
      const [preferences, attachments] = await Promise.all([
        resolveEmailDraftingPreferences(userId, workspace, connector, supabase),
        loadDraftAttachmentContent(userId, draftId, supabase)
      ]);
      return { workspace, draftPresentation, preferences, attachments };
    } catch (error) {
      await failClaimedEmailSend(claim,error,supabase);
      throw emailSendWorkflowError(error);
    }
  })();
  const calendarReply = draftPresentation.draftKind === "calendar_reply";
  let icalEvent: Awaited<ReturnType<typeof calendarReplyForDraft>> | undefined;
  if (calendarReply) {
    try {
      // An invite reply goes out only from its receiving mailbox account (step 7d).
      if (!sendingAccount || accountDraft?.smtp_identity_id) throw new EmailServiceConflictError("Responses can be sent only from a connected mailbox account.");
      icalEvent = await calendarReplyForDraft(userId, draftId, supabase);
    } catch (error) {
      await failClaimedEmailSend(claim, error, supabase);
      throw error instanceof EmailServiceConflictError ? error : emailSendWorkflowError(error);
    }
  }
  const draftBody = sanitizeDraftReplyBody(claim.suggested_reply);
  const sendSource = draftPresentation.composeSignature
    ? appendEmailDraftSignature(claim.suggested_reply, draftPresentation.composeSignature)
    : draftBody;
  const forward = draftPresentation.draftKind === "forward" ? splitForwardDraft(draftBody) : null;
  const authored = draftPresentation.draftKind === "forward" ? forward?.note ?? "" : draftBody;
  const formatted = renderBasicEmailFormatting(authored);
  const signature = sendSource.slice(draftBody.length).trim();
  const plainBody = formatted && forward ? joinForwardDraft(formatted.text, forward.original) : formatted?.text ?? draftBody;
  const sendText = formatted ? [plainBody, signature].filter(Boolean).join("\n\n") : sendSource;
  const sendClaim = { ...claim, high_priority: draftPresentation.highPriority, draft_kind: draftPresentation.draftKind, suggested_reply: sendText };
  let html: string;
  if (draftPresentation.draftKind === "forward" && draftPresentation.forwardHtmlBody) {
    const originalHtml = draftPresentation.forwardHtmlBody;
    const prefix = FORWARD_HTML_OPEN + renderForwardNoteHtml(authored);
    const forwardHtml = formatted && originalHtml.startsWith(prefix + FORWARD_HTML_DIVIDER)
      ? FORWARD_HTML_OPEN + formatted.html + originalHtml.slice(prefix.length)
      : originalHtml;
    html = appendForwardHtmlSignature(forwardHtml, draftBody, sendSource, preferences);
  } else if (formatted) {
    const suffix = [forward?.original, signature].filter(Boolean).join("\n\n");
    html = renderEmailReplyHtml(suffix, preferences, formatted.html);
  } else {
    html = renderEmailReplyHtml(sendText, preferences);
  }
  const preparedAt = performance.now();
  let sentMessageId: string;
  let accountProviderAttempted=false;
  let smtpSnapshot: Record<string,unknown> | undefined;

  try {
    if (!draftPresentation.composeSignature && sendSource !== claim.suggested_reply) {
      await updateClaimedDraftSuggestedReply(claim, sendSource, supabase);
    }
    await markEmailSendAttemptSending(claim.attempt_id, sendMethod, supabase);
    if (accountDraft?.smtp_identity_id) {
      const smtp = await authorizedSmtpSender(userId,accountDraft.smtp_identity_id,accountDraft.account_id ?? null,claim.from_email,accountDraft.smtp_profile_revision);
      accountProviderAttempted=true;
      const message = {
        to:validateRecipientAddresses(sendClaim.to_emails?.length ? sendClaim.to_emails : [sendClaim.to_email],"To"),
        cc:outboundEmailsForClaim(sendClaim,sendClaim.cc_emails),bcc:outboundEmailsForClaim(sendClaim,sendClaim.bcc_emails),
        subject:sendClaim.subject,text:sendClaim.suggested_reply,html,attachments,highPriority:sendClaim.high_priority,
        inReplyTo:sendClaim.original_message_id ?? undefined,references:sendClaim.original_references_header ?? []
      };
      const result = await submitIndependentMail(smtp, message);
      smtpSnapshot = {messageId:result.id,from:{name:smtp.identity.display_name,address:smtp.identity.email},replyTo:smtp.identity.reply_to ?? null,
        to:message.to,cc:message.cc,bcc:message.bcc,inReplyTo:message.inReplyTo ?? null,references:message.references,text:message.text,html};
      sentMessageId = sendingAccount ? accountSendReceipt(sendingAccount.id,result.id) : result.id;
    } else if(sendingAccount) {
      const leased=await claimMailAccount(userId,sendingAccount.id);
      let adapter:Awaited<ReturnType<typeof createMailAdapter>>|undefined;
      try {
        adapter=await createMailAdapter(leased.account, claim.from_email);
        accountProviderAttempted=true;
        const result=await adapter.send({highPriority:sendClaim.high_priority,to:validateRecipientAddresses(sendClaim.to_emails?.length?sendClaim.to_emails:[sendClaim.to_email],"To"),cc:outboundEmailsForClaim(sendClaim,sendClaim.cc_emails),bcc:outboundEmailsForClaim(sendClaim,sendClaim.bcc_emails),subject:sendClaim.subject,text:sendClaim.suggested_reply,html,attachments,inReplyTo:sendClaim.original_message_id??undefined,references:sendClaim.original_references_header??[],...(icalEvent?{icalEvent}:{})},async preparedId=>{
          sentMessageId=accountSendReceipt(sendingAccount.id,preparedId);
          const {error}=await supabase.from("email_send_attempts").update({provider_message_id:sentMessageId}).eq("id",claim.attempt_id).eq("user_id",userId).eq("account_id",sendingAccount.id);
          if(error)throw new Error("Unable to record provider draft identity.");
        });
        // Graph's 202 is the same acceptance Gmail's send returns, so it finalizes here like Gmail. Only a
        // timeout, network error or 5xx on the send request leaves the attempt unknown for sync to confirm.
        sentMessageId=accountSendReceipt(sendingAccount.id,result.id);
      } catch(error) {
        if(!accountProviderAttempted)throw error;
        if(error instanceof EmailServiceDeliveryError && !error.retryable)throw error;
        if(error instanceof MailSendNotSent) {
          await failClaimedEmailSend(claim,error,supabase);
          throw new EmailServiceDeliveryError(error.providerStatus===401||error.providerStatus===403
            ? "Outlook refused to send this message, so nothing was sent. Reconnect the account in Settings, then try again."
            : "Outlook did not accept this message, so nothing was sent. Try again.",true);
        }
        if(error instanceof MailAccountReadOnlyError) {
          await failClaimedEmailSend(claim,error,supabase);
          throw new EmailServiceConflictError(error.message);
        }
        await markClaimedEmailSendUnknown(claim,sentMessageId! || "",sendMethod,error,supabase);
        throw new EmailServiceDeliveryError("Delivery could not be confirmed. Check Sent before sending again.",false);
      } finally {
        await adapter?.close().catch(()=>console.error("[email-send] provider connection cleanup failed."));
        await releaseMailAccount(leased.account,leased.leaseId).catch(()=>console.error("[email-send] mailbox lease cleanup failed; the lease will expire."));
      }
    } else sentMessageId = sendWithGmailApi
      ? await sendClaimedGmailApiReply(sendClaim, connector, html, attachments, supabase)
      : hasStoredCredentials
      ? await sendClaimedSmtpReply(sendClaim, connector, html, attachments, supabase)
      : await sendClaimedResendReply(sendClaim, connector, html, attachments);
  } catch (error) {
    if (accountDraft?.smtp_identity_id && error instanceof SmtpSubmissionRejected) {
      await failClaimedEmailSend(claim,error,supabase);
      throw new EmailServiceDeliveryError(error.message,false);
    }
    if (accountDraft?.smtp_identity_id && accountProviderAttempted) {
      await markClaimedEmailSendUnknown(claim,"",sendMethod,new Error("SMTP submission could not be confirmed."),supabase);
      throw new EmailServiceDeliveryError("SMTP submission could not be confirmed. Check the outgoing server before sending again.",false);
    }
    if(sendingAccount || accountDraft?.smtp_identity_id) {if(!accountProviderAttempted)await failClaimedEmailSend(claim,error,supabase);throw error;}
    await failClaimedEmailSend(claim, error, supabase);
    throw emailDeliveryError(error, connector, sendMethod);
  }
  const providerAcceptedAt = performance.now();
  let sentAt: string | undefined;

  try {
    const receipt = smtpSnapshot
      ? await rpcRequired<EmailSendAttemptRow>(supabase,"om_finalize_independent_smtp_send",{
          p_user_id:userId,p_attempt_id:claim.attempt_id,p_provider_message_id:sentMessageId,p_snapshot:smtpSnapshot
        },"Could not record the accepted SMTP message.")
      : await finalizeEmailDraftSend(claim.attempt_id, sentMessageId, sendMethod, supabase);
    sentAt = receipt.completed_at ?? undefined;
  } catch (error) {
    await markClaimedEmailSendUnknown(claim, sentMessageId, sendMethod, error, supabase);
    if (claim.message_id) {
      await recordDraftFailureEvent({ userId, messageId: claim.message_id, draftId: claim.draft_id, stage: "draft_send", error });
    }
    throw new EmailServiceDeliveryError(
      "The email provider accepted the message, but Albarque could not confirm its status. Do not resend; check your Sent folder.",
      false
    );
  }
  if (calendarReply) {
    // An RSVP is not a written reply: it teaches no writing style and changes no follow-up state.
    await applySentCalendarReply(userId, draftId, supabase);
    const done = performance.now();
    return { sentAt, timing: {
      claimMs: roundEmailSendTiming(claimedAt - startedAt),
      preparationMs: roundEmailSendTiming(preparedAt - claimedAt),
      providerMs: roundEmailSendTiming(providerAcceptedAt - preparedAt),
      finalizationMs: roundEmailSendTiming(done - providerAcceptedAt),
      totalMs: roundEmailSendTiming(done - startedAt),
    } };
  }
  // Review capture failures must never turn a confirmed send into a resend prompt.
  if (!smtpSnapshot) try {
    const capture = await supabase.rpc("om_capture_sent_review", { p_user_id: userId, p_draft_id: draftId, p_sent_text: sendText });
    if (capture.error) throw new Error(capture.error.message);
  } catch (error) { console.error("[sent-review] capture failed:", error instanceof Error ? error.message : String(error)); }
  const finalizedAt = performance.now();
  void enqueueSentEmailLearning({ userId, sourceKind: "albarque_sent", draftId: claim.draft_id, db: supabase }).catch((error) => {
    console.error("[email-learning] could not enqueue Albarque sent mail:", error instanceof Error ? error.message : String(error));
  });

  try {
    const accountId = sendingAccount?.id;
    const nativeId = accountId ? nativeSendId(accountId, sentMessageId) ?? sentMessageId : sentMessageId;
    const automatic = await supabase.rpc("om_capture_sent_conversation", { p_user: userId, p_draft: draftId, p_sent_text: sendText, p_native_id: nativeId, p_done: afterSend === "done" });
    if (automatic.error) throw new Error(automatic.error.message);
    if (typeof automatic.data === "string") {
      await admitConversationEvent(userId, automatic.data, supabase);
      if (!accountDraft?.smtp_identity_id && accountId && nativeId) await hydrateSentFollowUpContext(userId, automatic.data, draftId, accountId, nativeId, supabase);
    }
  } catch (error) {
    console.error("[email-conversation] confirmed-send capture failed:", error instanceof Error ? error.message : String(error));
  }

  if (claim.message_id && afterSend === "done") try {
    await applyEmailTriageUpdate(
      userId,
      claim.message_id,
      { disposition: "archived", reason: "Reply sent and email marked done." },
      "user",
      supabase
    );
  } catch (error) {
    console.error("[email-service] post-send triage update failed:", error instanceof Error ? error.message : String(error));
  }

  const timing = {
    claimMs: roundEmailSendTiming(claimedAt - startedAt),
    preparationMs: roundEmailSendTiming(preparedAt - claimedAt),
    providerMs: roundEmailSendTiming(providerAcceptedAt - preparedAt),
    finalizationMs: roundEmailSendTiming(finalizedAt - providerAcceptedAt),
    totalMs: roundEmailSendTiming(finalizedAt - startedAt)
  };
  console.info("[email-send-performance]", {
    provider: claim.provider,
    sendMethod,
    draftKind: draftPresentation.draftKind,
    attachmentCount: attachments.length,
    ...timing
  });
  return { timing, sentAt };
}

function roundEmailSendTiming(value: number) {
  return Math.round(value * 10) / 10;
}

async function claimEmailDraftSend(
  userId: string,
  draftId: string,
  afterSend: EmailSendAfter,
  db: ReturnType<typeof createSupabaseAdmin>,
  expectedUpdatedAt?: string,
  independentSmtp = false
) {
  const claimFunction = independentSmtp ? "om_claim_independent_smtp_send" : expectedUpdatedAt ? "om_approval_claim_send" : "om_claim_email_draft_send";
  const { data, error } = await db.rpc(claimFunction, {
    ...(independentSmtp || expectedUpdatedAt ? { p_expected: expectedUpdatedAt ?? null } : {}),
    p_user_id: userId,
    p_draft_id: draftId,
    p_after_send: afterSend
  });
  if (error) {
    if (error.message.includes("OUTREACH_POLICY_BLOCKED")) {
      const reason = error.message.split("OUTREACH_POLICY_BLOCKED:")[1]?.split("\n")[0]?.trim();
      throw new EmailServiceConflictError(reason || "Outreach policy blocked this send.");
    }
    throw new Error(error.message);
  }

  const claim = firstRpcRow<EmailSendClaimRow>(data);
  if (claim) return claim;

  const { data: current, error: currentError } = await db
    .from("email_drafts")
    .select("id,state")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();
  if (currentError) throw new Error(currentError.message);
  if (!current) throw new EmailServiceNotFoundError("Draft not found.");

  const state = (current as EmailDraftStateRow).state;
  throw new EmailServiceConflictError(`Draft is ${state} and cannot be sent.`);
}

async function getDraftPresentationForClaim(
  userId: string,
  draftId: string,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const { data, error } = await db
    .from("email_drafts")
    .select("draft_kind,forward_html_body,compose_signature,reply_language,high_priority")
    .eq("user_id", userId)
    .eq("id", draftId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as Pick<EmailDraftRow, "draft_kind" | "forward_html_body" | "compose_signature"> & { reply_language?: string | null; high_priority?: boolean } | null;
  return {
    draftKind: (row?.draft_kind ?? "reply") as "reply" | "forward" | "new" | "calendar_reply",
    forwardHtmlBody: row?.forward_html_body?.trim() || undefined,
    composeSignature: parseComposeSignature(row?.compose_signature),
    highPriority: row?.high_priority === true,
    replyLanguage: row?.reply_language ?? null
  };
}

function appendForwardHtmlSignature(
  forwardHtml: string,
  originalText: string,
  sendText: string,
  preferences: EmailDraftingPreferences
) {
  if (!sendText.startsWith(originalText)) return forwardHtml;
  const suffix = sendText.slice(originalText.length).trim();
  return suffix ? forwardHtml + renderEmailReplyHtml(suffix, preferences) : forwardHtml;
}

async function updateClaimedDraftSuggestedReply(
  claim: EmailSendClaimRow,
  suggestedReply: string,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const result = await db
    .from("email_drafts")
    .update({
      suggested_reply: await encryptForUser(claim.user_id, suggestedReply, db),
      updated_at: new Date().toISOString()
    })
    .eq("user_id", claim.user_id)
    .eq("id", claim.draft_id);
  if (result.error) throw new Error(result.error.message);
}

async function markEmailSendAttemptSending(
  attemptId: string,
  sendMethod: EmailSendMethod,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  await rpcRequired<EmailSendAttemptRow>(
    db,
    "om_mark_email_send_attempt_sending",
    {
      p_attempt_id: attemptId,
      p_send_method: sendMethod
    },
    "Could not mark send attempt as sending."
  );
}

async function finalizeEmailDraftSend(
  attemptId: string,
  sentMessageId: string,
  sendMethod: EmailSendMethod,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  return rpcRequired<EmailSendAttemptRow>(
    db,
    "om_finalize_email_draft_send",
    {
      p_attempt_id: attemptId,
      p_provider_message_id: sentMessageId,
      p_send_method: sendMethod
    },
    "Could not finalize email send."
  );
}

async function failClaimedEmailSend(
  claim: EmailSendClaimRow,
  error: unknown,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const payload = sendAttemptErrorPayload(error);
  await rpcRequired<EmailSendAttemptRow>(
    db,
    "om_fail_email_draft_send",
    {
      p_attempt_id: claim.attempt_id,
      p_error_class: payload.errorClass,
      p_error_message: payload.errorMessage
    },
    "Could not fail email send attempt."
  ).catch((failError) => {
    console.error("[email-service] failed to record send failure:", failError instanceof Error ? failError.message : String(failError));
  });
  if (claim.message_id) {
    await recordDraftFailureEvent({ userId: claim.user_id, messageId: claim.message_id, draftId: claim.draft_id, stage: "draft_send", error });
  }
}

async function markClaimedEmailSendUnknown(
  claim: EmailSendClaimRow,
  sentMessageId: string,
  sendMethod: EmailSendMethod,
  error: unknown,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const payload = sendAttemptErrorPayload(error);
  await rpcRequired<EmailSendAttemptRow>(
    db,
    "om_mark_email_draft_send_unknown",
    {
      p_attempt_id: claim.attempt_id,
      p_provider_message_id: sentMessageId,
      p_send_method: sendMethod,
      p_error_class: payload.errorClass,
      p_error_message: payload.errorMessage
    },
    "Could not mark email send outcome as unknown."
  ).catch((unknownError) => {
    console.error("[email-service] failed to record unknown send outcome:", unknownError instanceof Error ? unknownError.message : String(unknownError));
  });
}

async function sendClaimedSmtpReply(
  claim: EmailSendClaimRow,
  connector: EmailConnectorRow,
  html: string,
  attachments: Array<{ filename: string; content: Buffer; contentType?: string; contentId?: string }> = [],
  db: ReturnType<typeof createSupabaseAdmin> = createSupabaseAdmin()
) {
  const isForward = claim.draft_kind === "forward" || claim.draft_kind === "new";
  const credentials = connector.auth_method === "oauth"
    ? {
        provider: connector.provider,
        fromEmail: connector.from_email,
        smtpHost: connector.smtp_host,
        smtpPort: connector.smtp_port,
        smtpSecure: connector.smtp_secure,
        smtpUsername: connector.oauth_granted_email ?? connector.from_email,
        smtpPassword: "",
        oauthAccessToken: await getValidGmailAccessToken(connector, db)
      }
    : {
        provider: connector.provider,
        fromEmail: connector.from_email,
        smtpHost: connector.smtp_host,
        smtpPort: connector.smtp_port,
        smtpSecure: connector.smtp_secure,
        smtpUsername: decryptSecret(connector.encrypted_smtp_username ?? ""),
        smtpPassword: decryptSecret(connector.encrypted_smtp_password ?? "")
      };

  return sendThreadedReply({
    credentials,
    to: outboundToEmailsForClaim(claim),
    cc: outboundEmailsForClaim(claim, claim.cc_emails),
    bcc: outboundEmailsForClaim(claim, claim.bcc_emails),
    subject: claim.subject,
    text: claim.suggested_reply,
    highPriority: claim.high_priority,
    html,
    attachments,
    inReplyTo: isForward ? "" : claim.original_message_id ?? "",
    references: isForward ? [] : sendReferencesForClaim(claim)
  });
}

async function sendClaimedGmailApiReply(
  claim: EmailSendClaimRow,
  connector: EmailConnectorRow,
  html: string,
  attachments: Array<{ filename: string; content: Buffer; contentType?: string; contentId?: string }>,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const isForward = claim.draft_kind === "forward" || claim.draft_kind === "new";
  return sendGmailApiMessage({
    accessToken: await getValidGmailAccessToken(connector, db),
    from: connector.from_email,
    to: outboundToEmailsForClaim(claim),
    cc: outboundEmailsForClaim(claim, claim.cc_emails),
    bcc: outboundEmailsForClaim(claim, claim.bcc_emails),
    subject: claim.subject,
    text: claim.suggested_reply,
    highPriority: claim.high_priority,
    html,
    attachments,
    inReplyTo: isForward ? undefined : claim.original_message_id ?? undefined,
    references: isForward ? [] : sendReferencesForClaim(claim)
  });
}

const GMAIL_ACCESS_TOKEN_EXPIRY_BUFFER_MS = 60_000;

async function getValidGmailAccessToken(
  connector: EmailConnectorRow,
  db: ReturnType<typeof createSupabaseAdmin>
): Promise<string> {
  if (connector.encrypted_oauth_access_token && connector.oauth_access_token_expires_at) {
    const expiresAt = Date.parse(connector.oauth_access_token_expires_at);
    if (Number.isFinite(expiresAt) && expiresAt - GMAIL_ACCESS_TOKEN_EXPIRY_BUFFER_MS > Date.now()) {
      try {
        return decryptSecret(connector.encrypted_oauth_access_token);
      } catch {
        // Fall through to refresh when the cached token cannot be decrypted.
      }
    }
  }

  if (!connector.encrypted_oauth_refresh_token) {
    throw new GmailOAuthReauthRequiredError();
  }

  const refreshToken = decryptSecret(connector.encrypted_oauth_refresh_token);

  try {
    const refreshed = await refreshGmailAccessToken(refreshToken);
    const { error } = await db
      .from("email_connectors")
      .update({
        encrypted_oauth_access_token: encryptSecret(refreshed.accessToken),
        oauth_access_token_expires_at: new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq("user_id", connector.user_id)
      .eq("provider", "gmail");

    if (error) {
      console.error("[email-service] failed to persist refreshed gmail access token:", error.message);
    }

    return refreshed.accessToken;
  } catch (error) {
    if (error instanceof GmailOAuthReauthRequiredError) {
      const { error: updateError } = await db
        .from("email_connectors")
        .update({
          status: "verification_failed",
          last_error: GMAIL_OAUTH_REAUTH_ERROR,
          updated_at: new Date().toISOString()
        })
        .eq("user_id", connector.user_id)
        .eq("provider", "gmail");

      if (updateError) {
        console.error("[email-service] failed to mark gmail connector for reauth:", updateError.message);
      }
    }
    throw error;
  }
}

async function sendClaimedResendReply(claim: EmailSendClaimRow, connector: EmailConnectorRow, html: string, attachments: Array<{ filename: string; content: Buffer; contentType?: string; contentId?: string }> = []) {
  const isForward = claim.draft_kind === "forward" || claim.draft_kind === "new";
  return sendResendThreadedReply({
    fromEmail: connector.from_email,
    to: outboundToEmailsForClaim(claim),
    cc: outboundEmailsForClaim(claim, claim.cc_emails),
    bcc: outboundEmailsForClaim(claim, claim.bcc_emails),
    subject: claim.subject,
    text: claim.suggested_reply,
    highPriority: claim.high_priority,
    html,
    attachments,
    inReplyTo: isForward ? "" : claim.original_message_id ?? "",
    references: isForward ? [] : sendReferencesForClaim(claim)
  });
}

function outboundEmailsForClaim(claim: EmailSendClaimRow, emails: string[] | null) {
  if (claim.draft_kind === "new" || claim.draft_kind === "forward") {
    return normalizeEmailList(emails ?? []);
  }
  return claim.reply_mode === "sender_only" ? [] : normalizeEmailList(emails ?? []);
}

function outboundToEmailsForClaim(claim: EmailSendClaimRow) {
  const toEmails = normalizeEmailList(claim.to_emails?.length ? claim.to_emails : [claim.to_email]);
  if (toEmails.length <= 1) return toEmails[0] ?? "";
  return toEmails;
}

function sendReferencesForClaim(claim: EmailSendClaimRow) {
  return [...(claim.original_references_header ?? []), claim.original_message_id].filter(
    (reference): reference is string => Boolean(reference)
  );
}

export function sendAttemptErrorPayload(error: unknown) {
  if (error instanceof Error) {
    return {
      errorClass: error.name === "Error" ? "Error" : error.name,
      errorMessage: redactEmails(error.message)
    };
  }

  return {
    errorClass: "UnknownError",
    errorMessage: redactEmails(String(error))
  };
}

function emailDeliveryError(error: unknown, connector: EmailConnectorRow, sendMethod: EmailSendMethod) {
  if (error instanceof EmailServiceConfigError) return error;

  if (error instanceof GmailOAuthReauthRequiredError) {
    return new EmailServiceConfigError("Gmail access was revoked. Reconnect Gmail with Google; no app password is required.");
  }

  const message = error instanceof Error ? error.message : String(error);
  const providerName = connector.provider === "gmail" ? "Gmail" : "Outlook";

  if (/\b(eauth|invalid login|authentication failed|app password|535)\b/i.test(message)) {
    if (connector.provider === "gmail" && connector.auth_method === "oauth") {
      return new EmailServiceConfigError(
        "Gmail rejected the Google authorization. Reconnect Gmail with Google; no app password is required."
      );
    }
    return new EmailServiceConfigError(
      `${providerName} rejected the saved sign-in. Reconnect your email in Settings and use a new app password.`
    );
  }

  if (error instanceof GmailApiSendError && (error.status === 401 || error.status === 403)) {
    return new EmailServiceConfigError("Gmail needs permission to send email. Reconnect Gmail with Google; no app password is required.");
  }

  if (sendMethod === "resend" && /\b(domain|sender).*(not verified|verify)|not verified.*\b(domain|sender)\b/i.test(message)) {
    return new EmailServiceConfigError(
      "The email delivery domain is not verified. Ask your workspace administrator to verify the sending domain."
    );
  }

  if (sendMethod === "resend" && /\b(api key|unauthorized|forbidden|restricted).*(resend|api|key)|\b(resend|api)\b.*\b(401|403)\b/i.test(message)) {
    return new EmailServiceConfigError(
      "The email delivery service is not configured correctly. Ask your workspace administrator to check the sender settings."
    );
  }

  if (/\b(timeout|timed out|econnreset|econnrefused|ehostunreach|enotfound|network)\b/i.test(message)) {
    return new EmailServiceDeliveryError("Email delivery is temporarily unavailable. Please try again in a moment.");
  }

  return new EmailServiceDeliveryError(
    "Email could not be sent. Please try again, or reconnect your email in Settings if the problem continues."
  );
}

function emailSendWorkflowError(error: unknown) {
  if (error instanceof MailAccountError) return new EmailServiceConflictError(error.message);
  if (
    error instanceof EmailServiceConfigError ||
    error instanceof EmailServiceNotFoundError ||
    error instanceof EmailServiceConflictError ||
    error instanceof EmailServiceDeliveryError
  ) {
    return error;
  }

  console.error("[email-service] email send workflow failed:", error instanceof Error ? error.message : String(error));
  return new EmailServiceDeliveryError("Email sending is temporarily unavailable. Please refresh and try again.");
}

async function rpcRequired<T>(
  db: ReturnType<typeof createSupabaseAdmin>,
  name: string,
  args: Record<string, unknown>,
  emptyMessage: string
) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  const row = firstRpcRow<T>(data);
  if (!row) throw new Error(emptyMessage);
  return row;
}

function firstRpcRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) {
    return (data[0] as T | undefined) ?? null;
  }
  return (data as T | null | undefined) ?? null;
}

async function resolveEmailDraftingPreferences(
  userId: string,
  workspace: Workspace,
  connector?: Pick<EmailConnectorRow,"provider"|"from_email"> | null,
  db = createSupabaseAdmin()
) {
  let configured = normalizeEmailDraftingPreferences(workspace.emailDraftingPreferences);
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL === "true" && connector?.from_email) {
    const account = await db.from("email_accounts").select("drafting_overrides").eq("user_id", userId).eq("provider", connector.provider).eq("email", connector.from_email.toLowerCase()).maybeSingle();
    if (account.error) throw new Error("Could not resolve account drafting settings.");
    if (account.data?.drafting_overrides) return mergeAccountDraftingPreferences(configured, account.data.drafting_overrides);
  }
  if (configured.signatureName) return configured;

  const profile = await db
    .from("profiles")
    .select("display_name")
    .eq("user_id", userId)
    .maybeSingle();

  const displayName =
    !profile.error && typeof profile.data?.display_name === "string" ? profile.data.display_name.trim() : "";
  return normalizeEmailDraftingPreferences(workspace.emailDraftingPreferences, {
    signatureName: displayName || displayNameFromAddress(connector?.from_email ?? "") || nameFromEmailAddress(connector?.from_email)
  });
}

function resolveWorkspaceAgentName(workspace: Workspace) {
  const answers = workspace.bootstrapAnswers;
  if (!answers) return undefined;
  if (answers.agentName === "custom") return answers.agentNameCustom || undefined;
  return answers.agentName;
}

function nameFromEmailAddress(value?: string | null) {
  const address = extractEmailAddress(value ?? "");
  const localPart = address.split("@")[0]?.trim();
  return localPart || "";
}

function replyRecipientName(sender: string | undefined, placeholder = "[Name]") {
  const display = displayNameFromAddress(sender ?? "");
  if (display) return display;
  const localPart = nameFromEmailAddress(sender);
  if (!localPart) return placeholder;
  const pretty = localPart
    .split(/[._+\-]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return pretty || placeholder;
}

const USER_DECISION_PLACEHOLDERS: Record<string, string> = {
  en: "[Your decision]", ja: "[ご自身の判断を記入]", zh: "[请填写您的决定]", ko: "[본인의 결정을 입력하세요]"
};

function hasUnresolvedDraftPlaceholder(body: string) {
  if (Object.values(USER_DECISION_PLACEHOLDERS).some(token => body.includes(token))) return true;
  if (/\[(?:name|recipient)\]/iu.test(body)) return true;
  // A saved reply inserted with no known recipient keeps its {name} token (email client gaps, step 6).
  if (hasSavedReplyPlaceholder(body)) return true;
  return Object.values(REPLY_NAME_PLACEHOLDERS).some((token) => body.includes(token));
}

function localizedContactLabel(row: { label?: string; localized_labels?: unknown } | null, language?: string | null) {
  if (!row) return "";
  const lang = normalizeEmailLanguage(language);
  const localized = row.localized_labels;
  if (lang && localized && typeof localized === "object") {
    const value = (localized as Record<string, unknown>)[lang];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return String(row.label ?? "").trim();
}

async function resolveRememberedRecipientName(userId: string, sender?: string, language?: string | null) {
  const email = extractEmailAddress(sender ?? "").trim().toLowerCase();
  if (!email) return null;
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("workspace_contacts")
    .select("label, localized_labels")
    .eq("user_id", userId)
    .ilike("email", email)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[email-service] recipient name lookup failed:", error.message);
    return null;
  }
  const label = localizedContactLabel(data as { label?: string; localized_labels?: unknown } | null, language);
  if (label) return label;

  // Fall back to secondary identities: an address known only as an identity of a contact.
  const { data: identity, error: identityError } = await supabase
    .from("workspace_contact_identities")
    .select("contact_id")
    .eq("user_id", userId)
    .eq("identity_type", "email")
    .eq("identity_value", email)
    .limit(1)
    .maybeSingle();
  if (identityError) {
    console.error("[email-service] recipient identity lookup failed:", identityError.message);
    return null;
  }
  const contactId = (identity as { contact_id?: string } | null)?.contact_id;
  if (!contactId) return null;
  const { data: contact, error: contactError } = await supabase
    .from("workspace_contacts")
    .select("label, localized_labels")
    .eq("user_id", userId)
    .eq("id", contactId)
    .maybeSingle();
  if (contactError) {
    console.error("[email-service] recipient identity contact lookup failed:", contactError.message);
    return null;
  }
  return localizedContactLabel(contact as { label?: string; localized_labels?: unknown } | null, language) || null;
}

async function rememberRecipientContactName(userId: string, email: string, name: string, language?: string | null) {
  const normalizedEmail = email.trim().toLowerCase();
  const label = name.trim();
  if (!normalizedEmail || !label) return;
  const lang = normalizeEmailLanguage(language);
  const supabase = createSupabaseAdmin();
  const { data: existing, error: lookupError } = await supabase
    .from("workspace_contacts")
    .select("id, localized_labels")
    .eq("user_id", userId)
    .ilike("email", normalizedEmail)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupError) throw new Error(lookupError.message);
  let contactId = (existing as { id?: string } | null)?.id ?? null;
  let existingLocalized = ((existing as { localized_labels?: unknown } | null)?.localized_labels ?? {}) as Record<string, unknown>;
  if (!contactId) {
    // The sender may be known only as a secondary identity of an existing contact.
    const { data: identity, error: identityError } = await supabase
      .from("workspace_contact_identities")
      .select("contact_id")
      .eq("user_id", userId)
      .eq("identity_type", "email")
      .eq("identity_value", normalizedEmail)
      .limit(1)
      .maybeSingle();
    if (identityError) throw new Error(identityError.message);
    contactId = (identity as { contact_id?: string } | null)?.contact_id ?? null;
    if (contactId) {
      const { data: identityContact, error: contactError } = await supabase
        .from("workspace_contacts")
        .select("localized_labels")
        .eq("user_id", userId)
        .eq("id", contactId)
        .maybeSingle();
      if (contactError) throw new Error(contactError.message);
      existingLocalized = ((identityContact as { localized_labels?: unknown } | null)?.localized_labels ?? {}) as Record<string, unknown>;
    }
  }
  const now = new Date().toISOString();
  if (contactId) {
    const patch: Record<string, unknown> = { updated_at: now };
    if (lang) {
      patch.localized_labels = { ...existingLocalized, [lang]: label };
    } else {
      patch.label = label;
    }
    const { error } = await supabase
      .from("workspace_contacts")
      .update(patch)
      .eq("user_id", userId)
      .eq("id", contactId);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await supabase.from("workspace_contacts").insert({
    user_id: userId,
    label,
    kind: "other",
    email: normalizedEmail,
    organization: null,
    organization_contact_id: null,
    status: "active",
    notes: "",
    entity_type: "person",
    primary_email_normalized: normalizedEmail,
    localized_labels: lang ? { [lang]: label } : {},
    importance: "normal",
    relationship_summary: "",
    last_interaction_at: null,
    next_follow_up_at: null,
    updated_at: now
  });
  if (error) throw new Error(error.message);
}

function replaceReplyGreetingName(body: string, name: string, preferences: EmailDraftingPreferences, language?: string | null) {
  const greeting = greetingTemplateForLanguage(preferences, language).replaceAll("{name}", name.trim()).replace(/(?:先生|教授)(?:様|さま)$/u, match => match.replace(/(?:様|さま)$/u,""));
  return normalizeReplyGreeting(body,greeting,greeting);
}

async function buildDraftForEmail(
  event: InboundEmailEvent,
  options: {
    backgroundDeadline?: number;
    telemetryMessageId?: string;
    connector?: EmailConnectorRow | null;
    isRevision?: boolean;
    replyLanguage?: string;
    emailChatContext?: EmailChatContext;
    previousSignature?: EmailDraftSignature;
  } = {}
) {
  const failClosed = Boolean(options.backgroundDeadline) || isDraftFailClosed();
  const invocation = await resolveAgentInvocation(event.userId);
  const workspace = invocation.workspace;
  const preferences = await resolveEmailDraftingPreferences(event.userId, workspace, options.connector);
  const workspaceLanguage = workspace.localePreference === "ja" ? "ja" : workspace.localePreference === "zh-CN" ? "zh" : "en";
  const replyLanguage = options.replyLanguage || detectEmailLanguage({ subject: event.subject, text: event.text }, workspaceLanguage);
  const replyStyle = { ...resolveReplyStyle(preferences, replyLanguage, event.from), ...(options.previousSignature ?? {}) };
  const rememberedRecipientName = await resolveRememberedRecipientName(event.userId, event.from, replyLanguage);
  const languageName = ({ en: "English", ja: "Japanese", zh: "Chinese", ko: "Korean" } as Record<string, string>)[replyLanguage] ?? replyLanguage;
  const agentName = resolveWorkspaceAgentName(workspace);
  const writingProfileInstruction = await getEmailWritingProfileGuidance(event.userId, replyLanguage);
  const telemetryMessageId = options.telemetryMessageId ?? event.messageId;
  const connectorConfigured = Boolean(options.connector);
  const connectorInstruction = connectorConfigured
    ? "A configured email connector already exists. Do not tell the user to connect Gmail or Outlook before sending."
    : "If sending setup appears missing, keep setup advice as an action item, not inside the reply body.";

  let result: AgentResponsePayload | undefined;
  try {
    result = await invocation.run({
      mode: "process_email_event",
      emailReplyStyle: replyStyle,
      userMessage: [
        `Draft an approval-ready reply to this inbound email: ${event.subject}`,
        "Keep emailDraft.summary to one brief sentence summarizing the reply draft.",
        `Write the reply in ${languageName}, the language of the inbound email. Keep the greeting, body, and closing consistent in that language.`,
        "Return the suggested reply body only. Do not include Subject, To, From, Cc, Bcc, Date, or other email header lines in suggestedReply.",
        options.isRevision
          ? "Revise the supplied current reply draft according to the user's revision feedback. Return a complete replacement draft, preserving correct details unless the feedback asks to change them."
          : "",
        options.backgroundDeadline
          ? `This is a user-requested background draft with no decision supplied. An incoming request, invitation, or suggested action is NOT the user's agreement. Do not accept an invitation, promise attendance/work, agree hours, or claim a decision on the user's behalf. In suggestedReply replace the undecided response with the exact placeholder ${USER_DECISION_PLACEHOLDERS[replyLanguage] ?? USER_DECISION_PLACEHOLDERS.en} and explain the choice to fill in. The placeholder is required. Keep sender-provided facts separate from the user's response. Preserve ambiguous times verbatim; never convert 9 o'clock to AM/PM or relative dates to calendar dates without explicit evidence. Summary and actionItems must also describe the decision as pending, never decided.`
          : "",
        connectorInstruction,
        writingProfileInstruction
      ].filter(Boolean).join("\n"),
      inboundEmailEvent: event,
      ...(options.emailChatContext ? { emailChatContext: options.emailChatContext } : {}),
    }, { disableTools: true, ...(options.backgroundDeadline ? { timeoutMs: Math.max(1, options.backgroundDeadline - Date.now()), maxInferenceAttempts: 1 } : {}) });
    await recordAgentUsageEvent({
      userId: event.userId,
      mode: "process_email_event",
      source: "email_draft",
      contextIds: { messageId: telemetryMessageId },
      response: result,
      success: Boolean(result.emailDraft) && !result.error,
      errorClass: result.emailDraft ? (result.error ? "runtime_error" : undefined) : "missing_email_draft"
    });

    if (!options.backgroundDeadline) await Promise.resolve()
      .then(() =>
        storeWorkingMemoryWrites(
          event.userId,
          result?.memoryWrites,
          new Date(event.receivedAt),
          undefined,
          memoryWriteSourceForInboundEmail(event),
          { emailMessageId: telemetryMessageId }
        )
      )
      .catch((error) => {
        console.error("Failed to store email memory writes", error);
      });

    if (result.emailDraft) {
      if (options.backgroundDeadline && !result.emailDraft.suggestedReply.includes(USER_DECISION_PLACEHOLDERS[replyLanguage] ?? USER_DECISION_PLACEHOLDERS.en)) {
        throw new DraftingUnavailableError("Draft omitted the required user decision placeholder.");
      }
      return {
        ...applyDraftingPreferencesToReply(result.emailDraft, preferences, agentName, event.from, { connectorConfigured, rememberedRecipientName, replyLanguage, previousSignature: options.previousSignature }),
        replyLanguage
      };
    }

    if (failClosed) {
      throw new DraftingUnavailableError("Runtime returned no draft.");
    }
  } catch (error) {
    await recordDraftFailureEvent({
      userId: event.userId,
      messageId: telemetryMessageId,
      stage: "draft_generation",
      error
    });
    if (!result) {
      await recordAgentUsageEvent({
        userId: event.userId,
        mode: "process_email_event",
        source: "email_draft",
        contextIds: { messageId: telemetryMessageId },
        success: false,
        errorClass: error instanceof Error ? error.name : "runtime_error"
      });
    }
    if (failClosed) {
      if (error instanceof DraftingUnavailableError) throw error;
      throw new DraftingUnavailableError("Drafting runtime failed.", error);
    }
    return {
      ...applyDraftingPreferencesToReply(fallbackDraft(event, replyLanguage), preferences, agentName, event.from, { connectorConfigured, rememberedRecipientName, replyLanguage, previousSignature: options.previousSignature }),
      replyLanguage
    };
  }

  if (failClosed) {
    const error = new DraftingUnavailableError("Runtime returned no draft and no error.");
    await recordDraftFailureEvent({
      userId: event.userId,
      messageId: telemetryMessageId,
      stage: "draft_generation",
      error
    });
    throw error;
  }
  return {
    ...applyDraftingPreferencesToReply(fallbackDraft(event, replyLanguage), preferences, agentName, event.from, { connectorConfigured, rememberedRecipientName, replyLanguage, previousSignature: options.previousSignature }),
    replyLanguage
  };
}

const FALLBACK_REPLY_BODIES: Record<string, string> = {
  en: "Thanks for reaching out. I am reviewing the details and will get back to you shortly.",
  ja: "ご連絡ありがとうございます。内容を確認のうえ、改めてご返信いたします。",
  zh: "感谢您的来信，我会尽快确认后回复您。"
};

function fallbackDraft(event: InboundEmailEvent, language = "en") {
  const actionItems = event.verificationMatched
    ? ["Forwarding verification email received."]
    : ["Review the inbound email before replying."];

  return {
    summary: event.text.slice(0, 500) || event.subject,
    suggestedReply: FALLBACK_REPLY_BODIES[language] ?? FALLBACK_REPLY_BODIES.en,
    actionItems
  };
}

function applyDraftingPreferencesToReply<T extends { suggestedReply: string }>(
  draft: T,
  preferences: EmailDraftingPreferences,
  agentName?: string | null,
  sender?: string,
  options: { connectorConfigured?: boolean; rememberedRecipientName?: string | null; replyLanguage?: string | null; previousSignature?: EmailDraftSignature } = {}
): T & { composeSignature: EmailDraftSignature } {
  const actionItems = "actionItems" in draft && Array.isArray(draft.actionItems)
    ? {
        actionItems: options.connectorConfigured
          ? draft.actionItems.filter((item) => !isConnectorSetupActionItem(item))
          : draft.actionItems
      }
    : {};

  const language = options.replyLanguage || "en";
  const style = resolveReplyStyle(preferences, language, sender);
  const placeholder = namePlaceholderFor(language);
  const name = options.rememberedRecipientName?.trim() || replyRecipientName(sender, placeholder);
  const fallback = style.greetingTemplate.replaceAll("{name}", name).replace(/(?:先生|教授)(?:様|さま)$/u, match => match.replace(/(?:様|さま)$/u, ""));
  const presentation = prepareReplyPresentation(draft.suggestedReply, preferences, language, sender ?? "", fallback, agentName ?? undefined, options.previousSignature, true);
  return { ...draft, ...actionItems, suggestedReply: presentation.body, composeSignature: presentation.signature };
}


function deriveReplySuggestion(currentText: string, generatedBody: string) {
  const current = currentText.trim();
  const generated = generatedBody.trim();
  if (!generated) return "";
  if (!current) return firstReplySuggestionChunk(generated);

  const normalizedCurrent = normalizeSuggestionComparable(current);
  const normalizedGenerated = normalizeSuggestionComparable(generated);
  if (normalizedGenerated.startsWith(normalizedCurrent)) {
    const suffix = generated.slice(current.length).trim();
    if (suffix) return firstReplySuggestionChunk(suffix);
  }

  const chunk = generated
    .split(/\n{2,}/u)
    .map((item) => item.trim())
    .find((item) => item && !normalizeSuggestionComparable(current).includes(normalizeSuggestionComparable(item)));
  return firstReplySuggestionChunk(chunk ?? generated);
}

function firstReplySuggestionChunk(value: string) {
  const paragraph = value.split(/\n{2,}/u).map((item) => item.trim()).find(Boolean) ?? value.trim();
  const sentenceMatch = paragraph.match(/^(.+?[.!?])(?:\s|$)/u);
  return (sentenceMatch?.[1] ?? paragraph).trim().slice(0, 600);
}

function fallbackReplySuggestion(currentText: string) {
  return currentText.trim()
    ? "I appreciate your message and will follow up with a clear answer."
    : "Thank you for letting me know.";
}

function normalizeSuggestionComparable(value: string) {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function isConnectorSetupActionItem(item: unknown) {
  if (typeof item !== "string") return false;
  return /\b(connect|set up|setup|configure|finish setup)\b.*\b(gmail|outlook|email)\b/i.test(item) ||
    /\b(gmail|outlook)\b.*\b(connect|set up|setup|configure|finished|send|sent)\b/i.test(item);
}

function memoryWriteSourceForInboundEmail(event: InboundEmailEvent): MemoryWriteServerSource {
  const provider = event.provider === "gmail" ? "gmail" : event.provider === "outlook" ? "outlook" : "email";
  return {
    sourceType: provider,
    sourceLabel: provider === "gmail" ? "Gmail email agent" : provider === "outlook" ? "Outlook email agent" : `${event.provider ?? "Email"} email agent`
  };
}

async function mapOwnedDraftRows(userId: string, rows: EmailDraftRow[], attachments?: Map<string, EmailAttachmentSummary[]>) {
  const selfEmails = rows.some(row => row.email_messages?.direction === "outgoing") ? profileSelfEmails((await getWorkspaceForUser(userId)).canonicalMemoryEntries) : [];
  const decrypted = await Promise.all(
    rows.map(async (row) => ({
      ...row,
      suggested_reply: await decryptForUser(userId, row.suggested_reply ?? ""),
    })),
  );
  return decrypted.map(row => ({ ...mapDraftRow(row, attachments?.get(row.id), selfEmails), ownerId: userId }));
}
async function mapOwnedDraftRow(userId: string, row: EmailDraftRow, attachments?: EmailAttachmentSummary[]) {
  const selfEmails = row.email_messages?.direction === "outgoing" ? profileSelfEmails((await getWorkspaceForUser(userId)).canonicalMemoryEntries) : [];
  const decrypted = {
    ...row,
    suggested_reply: await decryptForUser(userId, row.suggested_reply ?? ""),
  };
  return { ...mapDraftRow(decrypted, attachments, selfEmails), ownerId: userId };
}
export function mapDraftRow(row: EmailDraftRow, standaloneAttachments?: EmailAttachmentSummary[], selfEmails: string[] = []): PendingEmailDraft {
  const message = row.email_messages;
  const composeSignature = parseComposeSignature(row.compose_signature);
  const replyDefaults = message ? draftRecipientsForMessage(message, { from_email: row.from_email }, "reply_all", selfEmails) : undefined;
  const isTerminalStandaloneDraft = ["new", "forward", "reply"].includes(row.draft_kind ?? "reply") && ["sent", "delivered", "delivery_unknown"].includes(row.state);

  return {
    id: row.id,
    ownerId: row.user_id,
    accountId: row.account_id ?? undefined,
    ...(row.smtp_identity_id ? {smtpIdentityId:row.smtp_identity_id} : {}),
    provider: row.provider,
    draftKind: row.draft_kind ?? "reply",
    fromEmail: message ? extractEmailAddress(message.sender) : row.from_email,
    senderEmail: row.from_email,
    toEmail: row.to_emails?.[0] ?? row.to_email,
    toEmails: normalizeEmailList(row.to_emails?.length ? row.to_emails : [row.to_email ?? ""]),
    ccEmails: row.cc_emails ?? [],
    bccEmails: row.bcc_emails ?? [],
    replyMode: row.reply_mode ?? "reply_all",
    ...(replyDefaults ? { replyRecipients: { toEmails: [replyDefaults.toEmail], ccEmails: replyDefaults.ccEmails } } : {}),
    subject: row.subject,
    summary: row.summary,
    suggestedReply: isTerminalStandaloneDraft && composeSignature
      ? appendEmailDraftSignature(row.suggested_reply, composeSignature)
      : row.suggested_reply,
    composeSignature,
    highPriority: row.high_priority === true,
    replyLanguage: row.reply_language ?? undefined,
    actionItems: row.action_items ?? [],
    state: row.state,
    lastError: row.last_error ?? undefined,
    sendMethod: row.send_method ?? undefined,
    attachments: standaloneAttachments ?? [],
    receivedAt: message?.received_at ?? row.updated_at,
    createdAt: row.created_at ?? undefined,
    updatedAt: row.updated_at
  };
}

function validateHighPriority(value: unknown) {
  if (value !== undefined && typeof value !== "boolean") throw new EmailServiceConflictError("High priority must be true or false.");
}

function parseComposeSignature(value: unknown): EmailDraftSignature | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return normalizeEmailDraftSignature(value as Partial<EmailDraftSignature>);
}

export async function loadDraftAttachments(
  userId: string,
  draftIds: string[],
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const byDraft = new Map<string, EmailAttachmentSummary[]>();
  if (draftIds.length === 0) return byDraft;
  const { data, error } = await db
    .from("email_draft_attachments")
    .select("id,draft_id,filename,content_type,size_bytes,storage_bucket,storage_path")
    .eq("user_id", userId)
    .in("draft_id", draftIds)
    .order("filename", { ascending: true });
  if (error) throw new Error(error.message);
  for (const row of (data ?? []) as EmailDraftAttachmentRow[]) {
    const attachments = byDraft.get(row.draft_id) ?? [];
    const forwarded = !row.storage_path.startsWith(draftUploadPrefix(userId, row.draft_id));
    attachments.push({
      id: row.id, filename: row.filename, contentType: row.content_type,
      size: row.size_bytes ?? undefined, ...(forwarded ? { forwarded: true } : {}),
    });
    byDraft.set(row.draft_id, attachments);
  }
  return byDraft;
}

async function loadDraftAttachmentContent(
  userId: string,
  draftId: string,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const { data, error } = await db
    .from("email_draft_attachments")
    .select("filename,content_type,content_id,storage_bucket,storage_path")
    .eq("user_id", userId)
    .eq("draft_id", draftId);
  if (error) throw new Error(error.message);
  const attachments: Array<{ filename: string; content: Buffer; contentType?: string; contentId?: string }> = [];
  let totalBytes = 0;
  for (const row of (data ?? []) as EmailDraftAttachmentRow[]) {
    const result = await db.storage.from(row.storage_bucket).download(row.storage_path);
    if (result.error || !result.data) throw new Error(result.error?.message ?? `Could not load ${row.filename}.`);
    const content = Buffer.from(await result.data.arrayBuffer());
    totalBytes += content.length;
    if (totalBytes > MAX_OUTBOUND_DRAFT_ATTACHMENT_BYTES) {
      throw new EmailServiceConflictError("Attachments cannot exceed 25 MB per email.");
    }
    attachments.push({
      filename: row.filename,
      content,
      contentType: row.content_type,
      contentId: normalizeEmailContentId(row.content_id ?? undefined)
    });
  }
  return attachments;
}

function explicitReplyLanguage(instructions: string) {
  const languageNames: Record<string, string> = { japanese:"ja", 日本語:"ja", 日语:"ja", 日文:"ja", chinese:"zh", 中文:"zh", 中国語:"zh", english:"en", 英語:"en", 英文:"en", 英语:"en", korean:"ko", 韓国語:"ko", 韩语:"ko" };
  const match=instructions.match(/(?:reply|write|respond|draft|回答|返信|回复|回信|用|in|で)\s*(?:in\s+)?(japanese|chinese|english|korean|日本語|日语|日文|中文|中国語|英語|英文|英语|韓国語|韩语)/iu) ?? instructions.match(/(日本語|中文|英語|英文|韓国語)で(?:返信|回答|書)/u);
  return match ? languageNames[match[1].toLowerCase()] : "";
}
