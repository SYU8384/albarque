import { storedInboxWorkflows } from "./inbox-query";
import type { InboxMessageListItem, InboxViewCounts, MailStatus } from "./types";

export const processingQueues: MailStatus[] = ["suggestions", "important", "waiting", "fyi", "done"];
export const allInboxQueues: MailStatus[] = [...processingQueues, "spam", "trash"];

export function inboxQueueTotals(selected: MailStatus[], counts: InboxViewCounts | null, unreadCounts: InboxViewCounts | null, unreadOnly: boolean) {
  const scope = selected.length ? storedInboxWorkflows(selected) : allInboxQueues;
  const sum = (values: InboxViewCounts | null) => values ? scope.reduce((total, queue) => total + values[queue], 0) : null;
  return { matching: sum(unreadOnly ? unreadCounts : counts), unread: sum(unreadCounts) };
}

/** Delivery and approval state take precedence over the original triage suggestion. */
export function inboxProcessingStep(message: Pick<InboxMessageListItem, "workflowState" | "replyState" | "triage">) {
  if (["done", "spam", "trash"].includes(message.workflowState)) return message.workflowState;
  if (message.replyState === "delivery_problem" || message.replyState === "failed") return "deliveryProblem";
  if (message.replyState === "sending") return "sending";
  if (message.replyState === "draft_ready") return "draftReady";
  if (message.replyState === "sent") return "sent";
  if (message.workflowState === "suggestions") return message.triage.queue === "needs_reply" ? "replyNeeded" : "actionNeeded";
  return message.workflowState === "waiting" ? "fyi" : message.workflowState;
}
