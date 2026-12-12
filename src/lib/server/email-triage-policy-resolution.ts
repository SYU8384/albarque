import { calendarMoveGuard, reviewSavedCalendarMove } from "./email-calendar-move";
import { isGroundedWorkInvitation } from "./email-work-invitation";
import { resolveEvidenceTriage, type TriageEvidencePacket } from "@/lib/email-triage-evidence";
import { isBotReviewStatusUpdate, isRecipientCollaborationInvitation } from "./email-attention-intent";
import type {
  AgentEmailTriageResult,
  EmailTriageDisposition,
  InboundEmailEvent,
} from "@/lib/types";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";

import {
  classifyEmailWorkRelevance,
  transactionalAttention,
  isNoActionAcknowledgement,
  isOptionalBroadcastNotice,
  deterministicBroadcastTriageDecision,
  hasWorkRelevanceSignal,
  defaultSuggestedActionForQueue,
  isRecipientScopedAuthenticationCode,
  fallbackEmailTriageV2,
  isBulkPromotionalNotice,
  isRoutineScheduledBillingNotice,
  hasRecipientObligationOrRequest,
  classifyEmailBroadcast,
} from "./email-triage-classification";
import {
  hasAuthenticatedSender,
  normalizeAddress,
} from "./email-triage-message";
import { emailSenderKind, pressingNotice, senderFieldsFromEvent } from "@/lib/email-sender-kind";
import { senderReadsWithAi } from "./email-sender-ai";

type ResolvedAgentTriage = {
  triage: AgentEmailTriageResult;
  classifierSource: "agent" | "policy_guard";
  guardReason?: string;
};

const TRANSACTION_EXCEPTION_GUARD = "A transaction exception must remain visible.";
export const AUTOMATED_NOTICE_GUARD = "Company and system notices without a deadline and consequence stay in For review.";

/**
 * Final boundary: a company or system notice (codes, sign-in and security alerts, receipts,
 * renewals) is not something the owner must do. Unless it carries a hard deadline with a real
 * consequence, it leaves Needs reply/To do for For review, where the owner can still read it.
 */
export function keepAutomatedNoticesForReview(resolved: ResolvedAgentTriage, event: InboundEmailEvent, modelTriage?: AgentEmailTriageResult): ResolvedAgentTriage {
  const { triage } = resolved;
  if (triage.disposition !== "inbox" || (triage.queue !== "to_do" && triage.queue !== "needs_reply")) return resolved;
  if (resolved.guardReason === TRANSACTION_EXCEPTION_GUARD) return resolved;
  // A support desk answering the owner's own thread is a conversation, not a notice.
  if (triage.queue === "needs_reply" && (event.inReplyTo || event.references?.length)) return resolved;
  const sender = senderFieldsFromEvent(event);
  if (emailSenderKind({ ...sender, triage: { flags: triage.flags, queue: triage.queue } }) !== "automated") return resolved;
  if (isRoutineScheduledBillingNotice(event) && !triage.flags.includes("security")) {
    return {
      triage: {
        ...triage,
        queue: "review",
        action: "none",
        dueAt: undefined,
        flags: triage.flags.filter((flag) => flag !== "deadline" && flag !== "risk"),
        reason: `${triage.reason} Server policy kept a routine statement or scheduled billing notice in For review.`,
        suggestedAction: defaultSuggestedActionForQueue("review", "inbox"),
        evidence: [...(triage.evidence ?? []), "routine_scheduled_billing_notice"],
      },
      classifierSource: "policy_guard",
      guardReason: AUTOMATED_NOTICE_GUARD,
    };
  }
  if (pressingNotice({ verificationMatched: event.verificationMatched, triage })) return resolved;
  // An earlier relevance guard can drop the model's deadline while leaving the mail in To do.
  // A deadline with a consequence that the model found keeps it there, with that deadline.
  if (modelTriage && pressingNotice({ verificationMatched: event.verificationMatched, triage: modelTriage })) {
    const kept = modelTriage.flags.filter(flag => flag === "deadline" || flag === "risk");
    return { ...resolved, triage: { ...triage, dueAt: triage.dueAt ?? modelTriage.dueAt, flags: [...new Set([...triage.flags, ...kept])] } };
  }
  return {
    triage: {
      ...triage, queue: "review", action: "none",
      reason: `${triage.reason} Server policy kept a company or system notice in For review.`,
      suggestedAction: defaultSuggestedActionForQueue("review", "inbox"),
      evidence: [...(triage.evidence ?? []), "automated_sender_without_pressing_deadline"],
    },
    classifierSource: "policy_guard",
    guardReason: AUTOMATED_NOTICE_GUARD,
  };
}

export async function resolveAgentTriageWithServerPolicy(
  ...args: Parameters<typeof resolveAgentTriageWithServerPolicyInner>
): Promise<ResolvedAgentTriage> {
  const resolved = await resolveAgentTriageWithServerPolicyInner(...args);
  const [userId, model, event, , db] = args;
  const calendarTriage = await reviewSavedCalendarMove(userId, event, resolved.triage, db);
  return keepAutomatedNoticesForReview(calendarTriage ? {
    triage: calendarTriage.triage,
    classifierSource: "policy_guard",
    guardReason: calendarTriage.needsProposal ? calendarMoveGuard : "An explicit event date change needs calendar attention.",
  } : resolved, event, model);
}

async function resolveAgentTriageWithServerPolicyInner(
  userId: string,
  triage: AgentEmailTriageResult,
  event: InboundEmailEvent,
  message: EmailMessageTriageRow,
  db: SupabaseLike,
  evidence?: TriageEvidencePacket,
  workContext: readonly string[] = [],
): Promise<{
  triage: AgentEmailTriageResult;
  classifierSource: "agent" | "policy_guard";
  guardReason?: string;
}> {
  // Content precision guards must never undo provider Spam placement.
  // Explicit user routes/corrections run before this model-policy boundary.
  if (event.gmailLabels?.includes("SPAM")) return {
    triage: { ...triage, disposition: "spam", queue: "fyi", action: "none", priority: "low", flags: [], dueAt: undefined },
    classifierSource: "policy_guard", guardReason: "Preserved provider Spam placement.",
  };
  if (event.gmailLabels?.includes("TRASH") && (evidence || triage.workInvitation)) return {
    triage: { ...triage, disposition: "trash", queue: "fyi", action: "none", priority: "low", flags: [], dueAt: undefined, conversation: undefined },
    classifierSource: "policy_guard", guardReason: "Preserved provider Trash placement.",
  };
  const assessed = evidence ? resolveEvidenceTriage(triage, evidence) : undefined;
  if ((!assessed || (assessed.action === "none" && !assessed.assessment?.calendarCommitment)) && isGroundedWorkInvitation(triage, event, workContext)) {
    return {
      triage: {
        ...(assessed ?? triage),
        queue: "review", disposition: "inbox", action: "none", priority: "medium",
        relevance: "useful_work_context", flags: [], dueAt: undefined, conversation: undefined,
        reason: triage.reason, summary: triage.summary, suggestedAction: triage.suggestedAction,
      },
      classifierSource: "policy_guard",
      guardReason: "Time-sensitive optional invitation matched the owner's work context.",
    };
  }
  if (assessed) return { triage: assessed, classifierSource: "agent" };
  const relevance = classifyEmailWorkRelevance(event);
  // The owner asked for this sender's bulk mail to be read with AI, so the model's reading of it
  // stands instead of the broadcast guards below. A failed read fails the attempt so it is retried:
  // counting it as "not opted in" would turn an opted-in sender's review into FYI.
  const readsWithAi = await senderReadsWithAi(userId, message, db);
  const deterministicBroadcast = readsWithAi ? null : deterministicBroadcastTriageDecision(event);
  const modelSpamProtected = await isProtectedFromModelSpam(
    userId,
    message,
    db,
  );
  const strongWorkSignal = relevance.relevant || hasWorkRelevanceSignal(event);

  if (triage.disposition === "trash") {
    return {
      triage: {
        ...triage,
        disposition: "archived",
        queue: "fyi",
        priority:
          triage.priority === "high" || triage.priority === "low"
            ? "medium"
            : triage.priority,
        reason: `${triage.reason} Server policy changed automatic Trash to Done because Trash is user-only.`,
      },
      classifierSource: "policy_guard",
      guardReason:
        "Automatic Trash is blocked; Trash is a user lifecycle action only.",
    };
  }

  if (isBotReviewStatusUpdate(event)) return {
    triage: { ...triage, queue: "fyi", priority: "low", disposition: "inbox", action: "none", flags: [], dueAt: undefined,
      relevance: "useful_work_context", reason: "Automated review-worker status; no recipient action requested.",
      suggestedAction: "Read the final review when it arrives.", topicSlugs: ["update_automated"] },
    classifierSource: "policy_guard", guardReason: "Review status and the GitHub reply footer do not create an obligation.",
  };
  if (!readsWithAi && isOptionalBroadcastNotice(event)) return {
    triage: { ...triage, queue: "fyi", priority: "low", disposition: "inbox", action: "none", flags: [], dueAt: undefined,
      relevance: "generic_bulk", reason: "Optional broadcast announcement; no existing recipient obligation.", suggestedAction: "Read or opt in if useful.", topicSlugs: [] },
    classifierSource: "policy_guard", guardReason: "Broadcast email with no personal action request.",
  };
  if (isNoActionAcknowledgement(event)) return {
    triage: { ...triage, queue: "fyi", disposition: "inbox", action: "none", priority: "low", flags: [], dueAt: undefined,
      relevance: "useful_work_context", reason: "Latest message acknowledges receipt without a new request.", suggestedAction: "No new action requested." },
    classifierSource: "policy_guard", guardReason: "Quoted requests do not create new obligations in an acknowledgement.",
  };
  if (!readsWithAi && isBulkPromotionalNotice(event)) return {
    triage: { ...triage, queue: "fyi", priority: "low", disposition: "inbox", action: "none", flags: [], dueAt: undefined,
      relevance: "generic_bulk", reason: "Bulk promotional or marketing notice with no recipient-specific transaction or obligation.", suggestedAction: "Read if useful.", topicSlugs: [] },
    classifierSource: "policy_guard", guardReason: "Bulk marketing without a recipient obligation stays in FYI.",
  };
  if (relevance.platformOperational && !hasRecipientObligationOrRequest(event)) return {
    triage: { ...triage, queue: "fyi", priority: "low", disposition: "inbox", action: "none", flags: [], dueAt: undefined,
      reason: "Routine platform notification without a recipient action request.", suggestedAction: "Read if useful.", topicSlugs: ["operations", "update_automated"] },
    classifierSource: "policy_guard", guardReason: "Platform notifications without a recipient obligation default to FYI.",
  };
  const transaction = transactionalAttention(event);
  if (transaction === "update") return {
    triage: { ...triage, queue: "fyi", priority: "low", disposition: "inbox", action: "none",
      relevance: "useful_work_context", flags: [], dueAt: undefined,
      reason: "Routine transaction update; optional tracking and feedback links do not create an obligation.",
      suggestedAction: "No action requested.", topicSlugs: ["update_automated"],
      evidence: [...(triage.evidence ?? []), "routine_transaction_without_obligation"] },
    classifierSource: "policy_guard", guardReason: "Routine transaction updates belong in Updates.",
  };
  if (transaction === "action" && (triage.queue === "fyi" || triage.disposition !== "inbox")) return {
    triage: { ...triage, queue: "to_do", priority: "medium", disposition: "inbox", action: "do",
      relevance: "actionable_work", reason: "Recipient-specific transaction exception requires review.",
      suggestedAction: "Review the transaction exception and complete the requested action." },
    classifierSource: "policy_guard", guardReason: "A transaction exception must remain visible.",
  };

  if (
    relevance.platformOperational &&
    (triage.disposition !== "inbox" ||
      triage.queue !== "review" ||
      triage.flags.length > 0)
  ) {
    return {
      triage: {
        ...triage,
        disposition: "inbox",
        queue: "review",
        priority: triage.priority === "high" ? "medium" : triage.priority,
        flags: [],
        reason: `${triage.reason} Server policy kept automated platform failures in Important.`,
        suggestedAction: defaultSuggestedActionForQueue("review", "inbox"),
        topicSlugs: Array.from(
          new Set([
            ...triage.topicSlugs.filter((slug) => slug !== "issue_support"),
            "operations",
            "update_automated",
          ]),
        ),
        evidence: [...(triage.evidence ?? []), relevance.reason],
      },
      classifierSource: "policy_guard",
      guardReason:
        "Automated platform workflow failures stay visible in Important, not Suggestions.",
    };
  }

  if (
    deterministicBroadcast &&
    (triage.queue !== "fyi" ||
      triage.priority !== "low" ||
      triage.disposition !== "inbox" ||
      triage.flags.length > 0 ||
      Boolean(triage.dueAt) ||
      triage.topicSlugs.length > 0)
  ) {
    return {
      triage: {
        ...triage,
        queue: "fyi",
        priority: "low",
        disposition: "inbox",
        flags: [],
        dueAt: undefined,
        relevance: "generic_bulk",
        action: "none",
        reason: `${deterministicBroadcast.classification.reason} Server policy forced broadcast mail to FYI.`,
        summary:
          triage.summary || deterministicBroadcast.classification.summary,
        suggestedAction: deterministicBroadcast.classification.suggestedAction,
        topicSlugs: [],
        evidence: [
          ...(triage.evidence ?? []),
          ...deterministicBroadcast.broadcast.signals,
        ],
      },
      classifierSource: "policy_guard",
      guardReason: "Broadcast email with no personal action request.",
    };
  }

  if (isRecipientScopedAuthenticationCode(event)) {
    return {
      triage: {
        ...triage,
        disposition: "inbox",
        queue: "review",
        priority: "high",
        flags: ["security"],
        dueAt: undefined,
        action: "none",
        topicSlugs: [],
        reason:
          "Recipient-scoped authentication code. Server policy kept it out of Suggestions and removed its task deadline.",
        suggestedAction:
          "Use this code only if you requested the sign-in or registration.",
        evidence: Array.from(
          new Set([
            ...(triage.evidence ?? []),
            "recipient_scoped_authentication_code",
          ]),
        ),
      },
      classifierSource: "policy_guard",
      guardReason:
        "Authentication codes are short-lived security context, not work items.",
    };
  }

  if (relevance.passiveImportantNotice && triage.disposition === "inbox" && triage.queue === "fyi") {
    const fallback = fallbackEmailTriageV2(event, {
      verificationMatched: false,
      providerConfirmation: false,
    });
    const notice = fallback.flags.includes("security") ? "security notice" : "recipient-specific confirmation or financial notice";
    return {
      triage: {
        ...triage,
        queue: fallback.queue,
        priority: fallback.priority,
        relevance: fallback.queue === "review" ? "useful_work_context" : "actionable_work",
        action: fallback.queue === "needs_reply" ? "reply" : fallback.queue === "to_do" ? "do" : "none",
        flags: Array.from(new Set([...triage.flags, ...fallback.flags])),
        dueAt: undefined,
        suggestedAction: fallback.suggestedAction,
        topicSlugs: Array.from(new Set([...triage.topicSlugs, ...fallback.labelSlugs])),
        reason: `${triage.reason} Server policy preserved a ${notice}.`,
        evidence: [...(triage.evidence ?? []), relevance.reason],
      },
      classifierSource: "policy_guard",
      guardReason: "Recipient-specific confirmations, financial notices, and security alerts must stay visible.",
    };
  }

  if (isRecipientCollaborationInvitation(event) && (triage.queue === "fyi" || triage.disposition !== "inbox")) return {
    triage: { ...triage, queue: "review", disposition: "inbox", action: "none",
      priority: triage.priority === "low" ? "medium" : triage.priority,
      reason: "A recipient-specific collaboration invitation requires review.",
      suggestedAction: "Review the invitation and any requested work." },
    classifierSource: "policy_guard", guardReason: "Personal collaboration access must remain visible.",
  };

  const irrelevantExpectedDisposition: EmailTriageDisposition = "inbox";
  const irrelevantNeedsGuard =
    !relevance.relevant &&
    (triage.queue !== "fyi" ||
      triage.priority !== "low" ||
      triage.disposition !== irrelevantExpectedDisposition ||
      triage.flags.length > 0 ||
      Boolean(triage.dueAt) ||
      triage.topicSlugs.length > 0);

  // The guard exists to keep unrecognised mail out of Suggestions. On
  // one-to-one (non-broadcast) mail the keyword rules miss many genuine
  // notices (e.g. non-English security alerts), so a model review or
  // Suggestions verdict is capped at review rather than demoted to FYI. Bulk mail from a
  // sender the owner reads with AI is treated the same way, like mail from a person.
  if (
    irrelevantNeedsGuard &&
    (triage.queue === "review" || triage.queue === "needs_reply" || triage.queue === "to_do") &&
    triage.disposition === "inbox" &&
    (readsWithAi || !classifyEmailBroadcast(event).broadcast)
  ) {
    const reviewOnly: AgentEmailTriageResult = {
      ...triage,
      queue: "review",
      priority: triage.priority === "high" ? "medium" : triage.priority,
      action: "none",
      flags: [],
      dueAt: undefined,
      topicSlugs: [],
    };
    const changed =
      triage.queue !== "review" ||
      reviewOnly.priority !== triage.priority ||
      triage.action !== "none" ||
      triage.flags.length > 0 ||
      Boolean(triage.dueAt) ||
      triage.topicSlugs.length > 0;
    return changed
      ? {
          triage: {
            ...reviewOnly,
            suggestedAction: triage.queue === "review"
              ? triage.suggestedAction
              : defaultSuggestedActionForQueue("review", "inbox"),
            evidence: [...(triage.evidence ?? []), relevance.reason],
          },
          classifierSource: "policy_guard",
          guardReason:
            "Unconfirmed model verdict capped at review without action pressure; no deterministic work signal.",
        }
      : { triage, classifierSource: "agent" };
  }

  if (irrelevantNeedsGuard) {
    const fallback = fallbackEmailTriageV2(event, {
      verificationMatched: false,
      providerConfirmation: false,
    });
    return {
      triage: {
        ...triage,
        queue: fallback.queue,
        priority: fallback.priority,
        disposition: fallback.disposition,
        flags: fallback.flags,
        dueAt: undefined,
        reason: `${relevance.reason} Server policy guard kept this out of Suggestions.`,
        summary: triage.summary || fallback.summary,
        suggestedAction: fallback.suggestedAction,
        topicSlugs: [],
        evidence: [...(triage.evidence ?? []), relevance.reason],
      },
      classifierSource: "policy_guard",
      guardReason: "No personal work relevance signal.",
    };
  }

  if (
    triage.disposition === "spam" &&
    (strongWorkSignal || modelSpamProtected)
  ) {
    const guardReason = modelSpamProtected
      ? "Authenticated sender is protected by a recent Not spam correction."
      : "Personal work mail cannot be auto-spammed from model confidence alone.";
    return {
      triage: {
        ...triage,
        disposition: "inbox",
        queue:
          triage.action === "reply"
            ? "needs_reply"
            : triage.action === "wait"
              ? "waiting"
              : "review",
        priority: triage.priority === "low" ? "medium" : triage.priority,
        flags: Array.from(new Set([...triage.flags, "risk"])),
        reason: `${triage.reason} Server policy guard prevented automatic Spam.`,
      },
      classifierSource: "policy_guard",
      guardReason,
    };
  }

  return { triage, classifierSource: "agent" };
}

async function isProtectedFromModelSpam(
  userId: string,
  message: EmailMessageTriageRow,
  db: SupabaseLike,
) {
  if (!hasAuthenticatedSender(message)) return false;
  const identityValue =
    message.normalized_from_email || normalizeAddress(message.sender);
  if (!identityValue) return false;
  const { data, error } = await db
    .from("email_sender_profiles")
    .select("protected_from_model_spam_until")
    .eq("user_id", userId)
    .eq("identity_type", "sender")
    .eq("identity_value", identityValue)
    .maybeSingle();
  if (error || !data) return false;
  const until = (data as { protected_from_model_spam_until?: string | null })
    .protected_from_model_spam_until;
  return Boolean(until && new Date(until).getTime() > Date.now());
}
