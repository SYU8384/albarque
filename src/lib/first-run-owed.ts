import { emailActivity } from "./email-attention";
import { emailPrimaryAction } from "./today-activity";
import type { MailAccount } from "./email-accounts";
import type { InboxMessageListItem } from "./types";

/**
 * The first-run "what you owe" summary: the requests Today already keeps for the
 * User, limited to the last 30 days, with the top few named. Pure. It adds no
 * classifier and no model call; triage output and the Today projection are the
 * only inputs.
 */

export const FIRST_RUN_WINDOW_DAYS = 30;
export const FIRST_RUN_ROW_LIMIT = 5;
const DAY = 86_400_000;

export type FirstRunRow = {
  message: InboxMessageListItem;
  /** What the primary link is for: an existing draft, a reply to write, or work to do. */
  kind: "draft" | "reply" | "task";
};

const time = (value?: string | null) => {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
};

export function withinFirstRunWindow(message: InboxMessageListItem, now: Date) {
  const at = time(emailActivity(message));
  return at >= now.getTime() - FIRST_RUN_WINDOW_DAYS * DAY && at <= now.getTime() + DAY;
}

/** Urgent first, then the nearest deadline, then the most recent. */
function byAttention(a: InboxMessageListItem, b: InboxMessageListItem) {
  const urgent = Number(b.triage.priority === "high") - Number(a.triage.priority === "high");
  if (urgent) return urgent;
  const dueA = time(a.triage.dueAt) || Infinity, dueB = time(b.triage.dueAt) || Infinity;
  if (dueA !== dueB) return dueA < dueB ? -1 : 1;
  return time(emailActivity(b)) - time(emailActivity(a));
}

export function firstRunOwed(mail: InboxMessageListItem[], now: Date) {
  const recent = mail.filter(message => withinFirstRunWindow(message, now)).sort(byAttention);
  const rows: FirstRunRow[] = recent.slice(0, FIRST_RUN_ROW_LIMIT).map(message => ({
    message,
    kind: message.replyState === "draft_ready" ? "draft" : emailPrimaryAction(message) === "task" ? "task" : "reply",
  }));
  return { count: recent.length, rows };
}

/** Recent mail the system has not read with the agent yet: only the fallback triage covers it. */
export function unreadRecentCount(mail: InboxMessageListItem[], now: Date) {
  return mail.filter(message => withinFirstRunWindow(message, now) && message.triage.source === "fallback").length;
}

export type FirstRunStatus = "hidden" | "syncing" | "reading" | "failed" | "empty" | "ready";

export type FirstRunInput = {
  /** The User connected a mailbox in this workspace and has not dismissed the summary. */
  armed: boolean;
  accountsLoaded: boolean;
  accounts: MailAccount[];
  inboxLoading: boolean;
  inboxFailed: boolean;
  owed: number;
  reading: number;
};

/**
 * Never "empty" or "ready" before mail has been read: an account with no
 * completed first sync, or an inbox still loading, is progress; a failed read
 * is a failure, not an all-clear.
 */
export function firstRunStatus(input: FirstRunInput): FirstRunStatus {
  if (!input.armed) return "hidden";
  const active = input.accounts.filter(account => account.enabled !== false && account.status === "connected" && account.transport !== "legacy_smtp");
  if (input.accountsLoaded && !active.length && !input.accounts.some(account => account.enabled !== false)) return "hidden";
  if (!input.accountsLoaded) return "syncing";
  if (input.inboxFailed) return "failed";
  const syncing = active.some(account => !account.last_sync_at);
  if (syncing && active.every(account => account.last_error)) return "failed";
  if (!active.length) return "failed";
  if (syncing || input.inboxLoading) return "syncing";
  if (input.owed > 0) return input.reading > 0 ? "reading" : "ready";
  return input.reading > 0 ? "reading" : "empty";
}

const key = (owner: string) => "om-first-run-owed:v1:" + owner;

/** Where the User stands: armed when a mailbox was just connected, dismissed when they closed it. */
export function readFirstRun(owner: string): "armed" | "dismissed" | undefined {
  try {
    const value = window.localStorage.getItem(key(owner));
    return value === "armed" || value === "dismissed" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeFirstRun(owner: string, state: "armed" | "dismissed") {
  try {
    if (state === "armed" && readFirstRun(owner) === "dismissed") return;
    window.localStorage.setItem(key(owner), state);
  } catch { /* The summary is an optional convenience. */ }
}

const pendingKey = "om-first-run-owed:v1:pending";

/** Called where a mailbox connection completes. The signed-in workspace claims it on its next visit to Manager. */
export function noteMailboxConnected() {
  try { window.localStorage.setItem(pendingKey, new Date().toISOString()); } catch { /* Optional. */ }
}

/** Turns a pending connection into this User's armed summary, unless they already dismissed it. */
export function claimFirstRun(owner: string) {
  try {
    if (window.localStorage.getItem(pendingKey)) {
      window.localStorage.removeItem(pendingKey);
      writeFirstRun(owner, "armed");
    }
  } catch { /* Optional. */ }
  return readFirstRun(owner);
}
