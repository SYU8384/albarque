import { Forward } from "lucide-react";
import type { EmailTriageV2, EmailMessageCommand, InboxMessageListItem, RoutedEmailMessage } from "@/lib/types";
import { inboxMessageDrafts, inboxMessageDraft, getMessageTriage } from "./inbox-fallback-projection";
import { formatTriageLabel, formatShortDate } from "./inbox-format";
import { mailStatusFor } from "@/lib/triage-decision";

export function shouldWarnMissingAttachment(message: InboxMessageListItem) {
  const draftText = inboxMessageDrafts(message)
    .map((draft) => draft.suggestedReply)
    .join("\n");
  const sourceText = `${message.subject} ${message.cardPreview || message.preview}`;
  return (
    (message.attachments?.length ?? 0) === 0 &&
    /\b(attach|attached|attachment|enclosed)\b/i.test(
      `${draftText}\n${sourceText}`,
    )
  );
}

export function buildEmailTriagePresentation(
  message: RoutedEmailMessage,
  triage: EmailTriageV2,
) {
  const chips: string[] = [];
  if (triage.dueAt && triage.queue !== "waiting") {
    const due = formatShortDate(triage.dueAt);
    if (due) chips.push(`Due ${due}`);
  }
  for (const flag of triage.flags) {
    chips.push(formatTriageLabel(flag));
  }
  const customLabels = triage.labels.filter(
    (label) =>
      label.kind === "custom" && label.status === "active" && !label.isHidden,
  );
  for (const label of customLabels.slice(0, 2)) {
    chips.push(label.name);
  }
  if (customLabels.length > 2) {
    chips.push(`+${customLabels.length - 2} labels`);
  }

  return {
    chips: Array.from(new Set(chips)),
    statusLabel: getOutcomeStatusLabel(triage),
    nextStep: getOutcomeNextStep(message, triage),
  };
}

function isMessageInFocus(message: RoutedEmailMessage) {
  const triage = getMessageTriage(message);
  if (triage.disposition !== "inbox") return false;
  if (triage.priority === "high" && triage.queue !== "fyi") return true;
  if (triage.flags.length > 0) return true;
  if (!triage.dueAt) return false;
  const due = new Date(triage.dueAt);
  return (
    !Number.isNaN(due.getTime()) &&
    due.getTime() <= Date.now() + 7 * 24 * 60 * 60 * 1000
  );
}

function getOutcomeStatusLabel(
  triage: EmailTriageV2,
) {
  if (triage.disposition === "spam") return "workflows.spam";
  if (triage.disposition === "trash") return "workflows.trash";
  if (triage.disposition === "archived") return "workflows.done";
  if (triage.queue === "needs_reply") return "needsAttention";
  if (triage.queue === "to_do") return "needsAttention";
  if (triage.queue === "review") return "needsAttention";
  return "workflows.fyi";
}

function getOutcomeNextStep(
  message: RoutedEmailMessage,
  triage: EmailTriageV2,
) {
  if (triage.disposition === "spam")
    return "spam";
  if (triage.disposition === "trash" || triage.disposition === "archived")
    return "restore";
  if (isNoActionAutomatedMessage(message, triage))
    return "clear";
  if (triage.queue === "needs_reply") return "reply";
  if (triage.queue === "to_do")
    return "action";
  if (triage.queue === "review") return "review";
  return "fyi";
}

function isNoActionAutomatedMessage(
  message: RoutedEmailMessage,
  triage: EmailTriageV2,
) {
  if (triage.disposition !== "inbox") return false;
  if (triage.queue === "review") return false;
  if (
    triage.dueAt ||
    triage.flags.some(
      (flag) =>
        flag === "deadline" ||
        flag === "risk" ||
        flag === "security" ||
        flag === "vip",
    )
  ) {
    return false;
  }

  const labelSlugs = new Set(triage.labels.map((label) => label.slug));
  const sender = `${message.fromEmail} ${message.sender ?? ""}`.toLowerCase();
  const text =
    `${message.subject} ${triage.summary} ${message.cardPreview || message.preview} ${triage.reason}`.toLowerCase();
  const automatedSender =
    /\b(no[-_ ]?reply|do[-_ ]?not[-_ ]?reply|notifications?|automated|mailer-daemon)\b/.test(
      sender,
    );
  const automatedLabel = labelSlugs.has("update_automated");
  const concreteIssue =
    /\b(action required|reply required|respond|confirm your|verify|verification|security|risk|incident|outage|failed|failure|error|disabled|suspended|overdue|build failed|deployment failed)\b/.test(
      text,
    );

  return (automatedSender || automatedLabel) && !concreteIssue;
}

function isEmailOutcomeAction(
  action: EmailOutcomeAction | null,
): action is EmailOutcomeAction {
  return action !== null;
}

export type EmailOutcomeAction = {
  kind:
    | "auto_draft"
    | "command"
    | "details"
    | "draft"
    | "forward"
    | "manual_reply"
    | "open"
    | "open_draft"
    | "review_route";
  label: string;
  command?: EmailMessageCommand;
  draftId?: string;
  helpText?: string;
  ariaLabel?: string;
};

type EmailMessageActionModel = {
  canDraft: boolean;
  replyActions: EmailOutcomeAction[];
  workAction?: EmailOutcomeAction;
  openAction?: EmailOutcomeAction;
  supportActions: EmailOutcomeAction[];
  moveActions: EmailOutcomeAction[];
  detailsAction?: EmailOutcomeAction;
  dangerActions: EmailOutcomeAction[];
};

export function isDangerEmailCardAction(action: EmailOutcomeAction) {
  return action.command === "mark_spam" || action.command === "mark_trash";
}

export function replySubjectForMessage(subject: string) {
  const cleanSubject = subject.trim() || "(no subject)";
  return /^re:/iu.test(cleanSubject) ? cleanSubject : "Re: " + cleanSubject;
}

export function forwardSubjectForMessage(subject: string) {
  const cleanSubject = subject.trim() || "(no subject)";
  return /^fwd?:/iu.test(cleanSubject) ? cleanSubject : "Fwd: " + cleanSubject;
}

export function buildForwardPreview(message: InboxMessageListItem, fullBody?: string) {
  return [
    "From: " + message.sender,
    "To: " + (message.recipients.join(", ") || "Unknown"),
    ...(message.cc?.length ? ["Cc: " + message.cc.join(", ")] : []),
    "Subject: " + (message.subject || "(no subject)"),
    "",
    fullBody?.trim() || message.preview || "",
  ].join("\n");
}

export function getEmailMessageActionModelV2(
  message: InboxMessageListItem,
  triage: EmailTriageV2,
): EmailMessageActionModel {
  const detailsAction: EmailOutcomeAction = {
    kind: "details",
    label: "Triage details",
  };
  const openAction: EmailOutcomeAction = {
    kind: "open",
    label: "Open",
    ariaLabel: "Open message",
    helpText: "Open full message",
  };
  const moveToDoneAction: EmailOutcomeAction = {
    kind: "command",
    label: "Done",
    command: "archive",
  };
  const moveToFyiAction: EmailOutcomeAction = {
    kind: "command",
    label: "FYI",
    command: "mark_fyi",
  };
  const moveToSuggestionsAction: EmailOutcomeAction = {
    kind: "command",
    label: "Suggestions",
    command: "mark_suggestions",
  };
  const moveToImportantAction: EmailOutcomeAction = {
    kind: "command",
    label: "Important",
    command: "mark_important",
  };
  const spamAction: EmailOutcomeAction = {
    kind: "command",
    label: "Mark as spam",
    command: "mark_spam",
  };
  const deleteAction: EmailOutcomeAction = {
    kind: "command",
    label: "Delete",
    command: "mark_trash",
    helpText: "Moves this email to Trash.",
  };
  const permanentDeleteAction: EmailOutcomeAction = {
    kind: "command",
    label: "Delete forever",
    command: "permanent_delete",
    helpText:
      "Permanently deletes this email from your Gmail trash. This cannot be undone.",
  };
  const replyDraft = inboxMessageDraft(message, "reply");
  const forwardDraft = inboxMessageDraft(message, "forward");
  const writeReplyAction: EmailOutcomeAction = {
    kind: "manual_reply",
    label: "Write reply",
  };
  const autoDraftAction: EmailOutcomeAction = {
    kind: "auto_draft",
    label: "Ask Albarque to draft",
  };
  const forwardAction: EmailOutcomeAction = forwardDraft
    ? {
        kind: "open_draft",
        label: "Open forward draft",
        draftId: forwardDraft.id,
      }
    : { kind: "forward", label: "Forward" };
  const openReviewAction: EmailOutcomeAction = {
    kind: "review_route",
    label: "Open in Proposals",
  };
  const restoreAction: EmailOutcomeAction = {
    kind: "command",
    label: "Return to Important",
    command: "restore",
  };
  const notSpamAction: EmailOutcomeAction = {
    kind: "command",
    label: "Not spam",
    command: "not_spam",
  };
  const canDraft = triage.disposition === "inbox";
  const hasTerminalSourceDraft = inboxMessageDrafts(message).some((draft) =>
    ["sent", "delivered", "rejected"].includes(draft.state),
  );
  const replyDraftIsProtected =
    replyDraft?.state === "sending" || replyDraft?.state === "delivery_unknown";
  // A read-only Outlook account cannot send, so it offers no reply or forward.
  const sendDisabled = message.accountSendDisabled === true;
  const canShowReplyActions =
    canDraft && !sendDisabled && (!hasTerminalSourceDraft || triage.queue === "waiting") && !replyDraftIsProtected;
  const defaultReplyActions: EmailOutcomeAction[] = !canShowReplyActions
    ? []
    : replyDraft && !["sent", "delivered", "rejected"].includes(replyDraft.state)
      ? [
          {
            kind: "open_draft",
            label: "Open reply draft",
            draftId: replyDraft.id,
          },
        ]
      : [writeReplyAction, autoDraftAction];

  function identityForAction(action: EmailOutcomeAction) {
    return action.command ?? `${action.kind}:${action.label}`;
  }

  function currentWorkflowDestination() {
    if (triage.disposition !== "inbox") return null;
    return triage.queue === "waiting" ? "fyi" : mailStatusFor(triage);
  }

  function workflowMoveActions() {
    const currentDestination = currentWorkflowDestination();
    if (!currentDestination) return [];
    const current = currentDestination === "suggestions" || currentDestination === "important" ? "attention" : currentDestination;
    return [
      { destination: "attention", action: { ...moveToImportantAction, label: "For review" } },
      { destination: "fyi", action: moveToFyiAction },
      { destination: "done", action: moveToDoneAction },
    ].filter(({ destination }) => destination !== current).map(({ action }) => action);
  }

  function uniqueActions(actions: EmailOutcomeAction[]) {
    const actionsById = new Map<string, EmailOutcomeAction>();
    for (const action of actions) {
      const identity = identityForAction(action);
      if (actionsById.has(identity)) continue;
      actionsById.set(identity, action);
    }
    return Array.from(actionsById.values());
  }

  function build({
    workAction,
    replyActions = defaultReplyActions,
    supportActions = [],
    dangerActions = [spamAction, deleteAction],
    details = detailsAction,
    includeOpen = triage.disposition !== "system_hidden",
    includeMoveActions = triage.disposition === "inbox",
  }: {
    workAction?: EmailOutcomeAction;
    replyActions?: EmailOutcomeAction[];
    supportActions?: EmailOutcomeAction[];
    dangerActions?: EmailOutcomeAction[];
    details?: EmailOutcomeAction;
    includeOpen?: boolean;
    includeMoveActions?: boolean;
  } = {}): EmailMessageActionModel {
    const sends = (action: EmailOutcomeAction | undefined) =>
      action !== undefined && ["manual_reply", "auto_draft", "draft", "open_draft", "forward"].includes(action.kind);
    return {
      canDraft,
      replyActions: uniqueActions(sendDisabled ? [] : replyActions),
      workAction: sendDisabled && sends(workAction) ? undefined : workAction,
      openAction: includeOpen ? openAction : undefined,
      supportActions: uniqueActions([
        ...(canDraft && !hasTerminalSourceDraft && !sendDisabled ? [forwardAction] : []),
        ...(sendDisabled ? supportActions.filter((action) => !sends(action)) : supportActions),
      ]),
      moveActions: includeMoveActions ? workflowMoveActions() : [],
      detailsAction: details,
      dangerActions,
    };
  }

  if (triage.disposition === "spam") {
    return {
      canDraft: false,
      replyActions: [],
      workAction: notSpamAction,
      openAction,
      supportActions: [],
      moveActions: [],
      detailsAction,
      dangerActions: [deleteAction],
    };
  }

  if (triage.disposition === "trash") {
    return {
      canDraft: false,
      replyActions: [],
      workAction: restoreAction,
      openAction,
      supportActions: [],
      moveActions: [],
      detailsAction,
      dangerActions: [permanentDeleteAction],
    };
  }

  if (triage.disposition === "archived") {
    return {
      canDraft: false,
      replyActions: [],
      workAction: restoreAction,
      openAction,
      supportActions: [],
      moveActions: [],
      detailsAction,
      dangerActions: [deleteAction],
    };
  }

  if (triage.disposition === "system_hidden") {
    return {
      canDraft: false,
      replyActions: [],
      supportActions: [],
      moveActions: [],
      detailsAction,
      dangerActions: [],
    };
  }

  if (message.replyState === "delivery_problem") {
    return build();
  }

  if (message.replyState === "draft_ready") {
    return build();
  }

  if (message.replyState === "sending") {
    return build({
      includeMoveActions: false,
      dangerActions: [],
      supportActions: [],
    });
  }

  if (message.replyState === "sent") {
    return build({ includeMoveActions: false, dangerActions: [] });
  }

  if (
    message.workState === "pending_review" ||
    message.workState === "pending" ||
    message.workState === "approved" ||
    message.workState === "applied"
  ) {
    return build({
      workAction: openReviewAction,
    });
  }

  return build();
}
