import { draftFailureDetails, draftFailureRequestId } from "@/lib/draft-failure-diagnostics.mjs";
import type { EmailDraftState } from "@/lib/types";

export const inboxVisibleDraftStates = ["draft", "failed", "bounced", "complained", "delivery_unknown"] satisfies EmailDraftState[];
export const editableDraftStates = ["draft", "failed", "bounced", "complained"] satisfies EmailDraftState[];
export const activeDraftStates = [...editableDraftStates, "sending", "delivery_unknown"] satisfies EmailDraftState[];
export const inboundDraftState = "draft" satisfies EmailDraftState;

export function isEditableDraftState(state: EmailDraftState) {
  return (editableDraftStates as readonly EmailDraftState[]).includes(state);
}

export function saveDraftUpdate(suggestedReply: string, now = new Date().toISOString()) {
  return {
    suggested_reply: suggestedReply,
    state: "draft" as EmailDraftState,
    last_error: null,
    sent_message_id: null,
    send_method: null,
    updated_at: now
  };
}

export function rejectDraftUpdate(now = new Date().toISOString()) {
  return {
    state: "rejected" as EmailDraftState,
    updated_at: now
  };
}

export function sendingDraftUpdate(now = new Date().toISOString()) {
  return {
    state: "sending" as EmailDraftState,
    last_error: null,
    updated_at: now
  };
}

export function sentDraftUpdate(
  sentMessageId: string,
  sendMethod: "resend" | "smtp" = "resend",
  now = new Date().toISOString()
) {
  return {
    state: "sent" as EmailDraftState,
    sent_message_id: sentMessageId,
    send_method: sendMethod,
    last_error: null,
    updated_at: now
  };
}

export function failedDraftUpdate(error: unknown, now = new Date().toISOString()) {
  return {
    state: "failed" as EmailDraftState,
    last_error: error instanceof Error ? error.message : String(error),
    updated_at: now
  };
}

export function deliveryUnknownDraftUpdate(
  sentMessageId: string,
  sendMethod: "resend" | "smtp",
  error: unknown,
  now = new Date().toISOString()
) {
  return {
    state: "delivery_unknown" as EmailDraftState,
    sent_message_id: sentMessageId,
    send_method: sendMethod,
    last_error: error instanceof Error ? error.message : String(error),
    updated_at: now
  };
}

export function deliveredDraftUpdate(now = new Date().toISOString()) {
  return {
    update: {
      state: "delivered" as EmailDraftState,
      updated_at: now
    },
    allowedCurrentStates: ["sent", "delivery_unknown"] satisfies EmailDraftState[]
  };
}

export function bouncedDraftUpdate(reason: string, now = new Date().toISOString()) {
  return {
    update: {
      state: "bounced" as EmailDraftState,
      last_error: reason,
      updated_at: now
    },
    allowedCurrentStates: ["sent", "delivered", "delivery_unknown"] satisfies EmailDraftState[]
  };
}

export function complainedDraftUpdate(reason: string, now = new Date().toISOString()) {
  return {
    update: {
      state: "complained" as EmailDraftState,
      last_error: reason,
      updated_at: now
    },
    allowedCurrentStates: ["sent", "delivered", "bounced", "delivery_unknown"] satisfies EmailDraftState[]
  };
}

const EMAIL_REDACTION_REGEX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

type DraftFailureStage = "draft_generation" | "draft_send" | "draft_manual_write";

export type DraftFailureEventInput = {
  userId: string;
  messageId: string;
  stage: DraftFailureStage;
  error: unknown;
  draftId?: string | null;
  requestId?: string | null;
  connectorId?: string | null;
};

export function redactEmails(value: string): string {
  return value.replace(EMAIL_REDACTION_REGEX, "[redacted-email]");
}

export function buildDraftFailureEventRow(input: DraftFailureEventInput) {
  const details = draftFailureDetails(input.error instanceof Error ? input.error.name : undefined);
  return {
    user_id: input.userId,
    draft_id: input.draftId ?? null,
    message_id: input.messageId,
    stage: input.stage,
    error_class: details.errorClass,
    error_message: details.errorMessage,
    request_id: draftFailureRequestId(input.requestId),
    connector_id: input.connectorId ?? null
  };
}
