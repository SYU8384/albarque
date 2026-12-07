/** Legacy identifiers are isolated here to preserve stored jobs and retry identity. */
export function normalizeUpdatesAction(payload: { updatesAction?: unknown; forYouAction?: unknown }): { valid: boolean; action?: "draft" } {
  if ([payload.updatesAction, payload.forYouAction].some(value => value !== undefined && value !== "draft")) return { valid: false };
  return { valid: true, ...((payload.updatesAction ?? payload.forYouAction) === "draft" ? { action: "draft" as const } : {}) };
}

/** The persisted RPC payload stays compatible with already admitted requests. */
export function persistedUpdatesAction(action?: "draft") { return action ? { forYouAction: action } : {}; }
export function updatesAssessmentKey(jobId: string, attempts: number) { return `for-you-${jobId}-${attempts}`; }
export function updatesActionConversationKey(messageId: string) { return `for-you-actions-${messageId}`; }

export const updatesAssessmentErrorCodes = ["LLM_BLOCKED: automatic_exhausted", "UPDATES_ASSESSMENT_FAILED", "LLM_BLOCKED: unreachable", "NATIVE_EXECUTION_FAILED"];
export const updatesPublicationErrorCodes = ["FOR_YOU_EVIDENCE_CHANGED", "UPDATES_EVIDENCE_CHANGED"];
/** Old persisted errors remain readable; new work emits only Updates names. */
export function updatesFailure(message: string) {
  if (updatesPublicationErrorCodes.some(code=>message.includes(code))) {
    return { code: "UPDATES_EVIDENCE_CHANGED", phase: "publication" as const, message: "The email context changed before this update could be published." };
  }
  return { code: message, phase: "assessment" as const, message: "Some eligible emails have not been assessed because processing failed. Updates may be incomplete." };
}
