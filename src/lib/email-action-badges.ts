import type { EmailActionJob, EmailActionType } from "@/lib/server/email-action-jobs";

export type EmailActionBadgeState = "none" | "suggested" | "active" | "done";

export const emailActionBadgeOrder: EmailActionType[] = ["reply", "contacts", "work", "calendar", "research"];

export type EmailActionSuggestionSource = {
  queue?: string | null;
  recommendedAction?: string | null;
};

export function suggestedActionsForMessage(source: EmailActionSuggestionSource): Set<EmailActionType> {
  const suggested = new Set<EmailActionType>();
  if (source.queue === "needs_reply" || source.recommendedAction === "reply") {
    suggested.add("reply");
  }
  if (source.queue === "to_do" || source.recommendedAction === "create_work") {
    suggested.add("work");
    suggested.add("contacts");
  }
  if (source.queue === "to_do") {
    suggested.add("reply");
  }
  return suggested;
}

export function badgeStatesForMessage(
  source: EmailActionSuggestionSource,
  jobs: Pick<EmailActionJob, "actionType" | "status">[]
): Record<EmailActionType, EmailActionBadgeState> {
  const suggested = suggestedActionsForMessage(source);
  const latestStatusByAction = new Map<EmailActionType, EmailActionJob["status"]>();
  for (const job of jobs) {
    if (!latestStatusByAction.has(job.actionType)) {
      latestStatusByAction.set(job.actionType, job.status);
    }
  }
  const stateFor = (action: EmailActionType): EmailActionBadgeState => {
    const status = latestStatusByAction.get(action);
    if (status === "queued" || status === "running") return "active";
    if (status === "succeeded") return "done";
    return suggested.has(action) ? "suggested" : "none";
  };
  return {
    reply: stateFor("reply"),
    contacts: stateFor("contacts"),
    work: stateFor("work"),
    calendar: stateFor("calendar"),
    research: stateFor("research")
  };
}
