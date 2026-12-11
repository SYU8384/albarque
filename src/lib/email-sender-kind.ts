import type { RoutedEmailMessage } from "./email-types";

/**
 * Who an email comes from, for deciding whether it may take a Today row.
 * - person: a human writing to the User directly.
 * - list: a discussion list (List-Id, Gmail Forums) where a human may still ask the User something.
 * - automated: a company or system notice (codes, sign-in and security alerts, receipts,
 *   statements, renewals, newsletters). The User checks these in Inbox.
 */
export type EmailSenderKind = "person" | "list" | "automated";

/** Addresses only a system uses. */
const SYSTEM_LOCAL_PART = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|notify|alerts?|announce|news(?:letter)?|mail[-_.]?magazine|magazine|marketing|promo(?:tions?)?|mailer(?:-daemon)?|bounces?|auto(?:mated)?|verify|verification|campaign|digest)(?:[-_.+][^@]*)?@|(?:^|[-_.])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|mailer(?:-daemon)?|bounces?)(?:[-_.+][^@]*)?@/i;
/** Shared role addresses: usually notices, but a person can write from them (a venue's info@ asking for rates). */
const ROLE_LOCAL_PART = /(?:^(?:security|accounts?|info(?:rmation)?|support|service|system|updates?|billing|receipts?|orders?|confirm(?:ation)?|members?|customer(?:[-_.]?service)?|reminders?)|[-_](?:info|billing|receipts?|statements?|alerts?))(?:[-_.+][^@]*)?@/i;
const AUTOMATED_GMAIL_CATEGORIES = new Set(["CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_SOCIAL"]);

type SenderFields = Pick<RoutedEmailMessage, "fromEmail" | "verificationMatched"> &
  Partial<Pick<RoutedEmailMessage, "normalizedFromEmail" | "listId" | "listUnsubscribe" | "bulkIndicators" | "gmailLabels">> & {
    triage?: Partial<Pick<RoutedEmailMessage["triage"], "flags" | "queue">>;
  };

const addressOf = (value: string | undefined) => /[^\s<>"]+@[^\s<>"]+/.exec(value ?? "")?.[0].toLowerCase() ?? "";

/** Sender fields from a stored email_messages row (snake_case), for server pipelines. */
export function senderFieldsFromRow(row: {
  sender: string; normalized_from_email?: string | null; list_id?: string | null; list_unsubscribe?: string | null;
  bulk_indicators?: string[] | null; gmail_labels?: string[] | null; verification_matched?: boolean | null; triage_flags?: string[] | null;
  triage_queue?: string | null;
}): SenderFields {
  type Triage = NonNullable<SenderFields["triage"]>;
  return {
    fromEmail: row.sender, normalizedFromEmail: row.normalized_from_email ?? undefined, listId: row.list_id ?? undefined,
    listUnsubscribe: row.list_unsubscribe ?? undefined, bulkIndicators: row.bulk_indicators ?? [], gmailLabels: row.gmail_labels ?? [],
    verificationMatched: Boolean(row.verification_matched),
    triage: { flags: (row.triage_flags ?? []) as Triage["flags"], queue: (row.triage_queue ?? undefined) as Triage["queue"] },
  };
}

/** Sender fields from an inbound event, for triage before the row is final. */
export function senderFieldsFromEvent(event: Pick<import("./email-types").InboundEmailEvent,
  "from" | "normalizedFromEmail" | "listId" | "listUnsubscribe" | "bulkIndicators" | "gmailLabels" | "verificationMatched">): SenderFields {
  return {
    fromEmail: event.from, normalizedFromEmail: event.normalizedFromEmail, listId: event.listId, listUnsubscribe: event.listUnsubscribe,
    bulkIndicators: event.bulkIndicators, gmailLabels: event.gmailLabels, verificationMatched: event.verificationMatched,
  };
}

/** True for a sender address that only a system uses (no-reply@, notifications@, newsletter@ …). */
export function automatedSenderAddress(address: string | undefined) {
  return SYSTEM_LOCAL_PART.test(addressOf(address));
}

/** True for a shared role address (info@, support@, billing@ …), which a person may still write from. */
export function roleSenderAddress(address: string | undefined) {
  return ROLE_LOCAL_PART.test(addressOf(address));
}

export function emailSenderKind(mail: SenderFields): EmailSenderKind {
  const labels = mail.gmailLabels ?? [];
  const address = mail.normalizedFromEmail || mail.fromEmail;
  if (mail.verificationMatched || mail.triage?.flags?.includes("marketing") ||
      labels.some(label => AUTOMATED_GMAIL_CATEGORIES.has(label)) || automatedSenderAddress(address) ||
      // A role address (info@, support@, security@) is a notice unless it is asking the owner for a reply.
      (ROLE_LOCAL_PART.test(addressOf(address)) && mail.triage?.queue !== "needs_reply")) return "automated";
  if (mail.listId?.trim() || labels.includes("CATEGORY_FORUMS") || /@(?:list|lists)\./i.test(addressOf(address))) return "list";
  if (mail.listUnsubscribe?.trim() || mail.bulkIndicators?.length) return "automated";
  return "person";
}

/**
 * Whether an email's sender lets it take a Today row. A person always may; list mail only when
 * it asks for a reply or carries a deadline; automated mail only with a hard deadline and a real
 * consequence (not low priority, or a risk flag). Everything else stays in Inbox.
 */
export function senderEarnsToday(mail: SenderFields & { triage: Pick<RoutedEmailMessage["triage"], "queue" | "priority" | "flags"> & { dueAt?: string | null } }) {
  const kind = emailSenderKind(mail);
  if (kind === "person") return true;
  if (kind === "list") return pressingNotice(mail) || mail.triage.queue === "needs_reply";
  return pressingNotice(mail);
}

/** How long an Update for an automated notice waits for final triage before it is skipped. */
export const AUTOMATED_UPDATE_TRIAGE_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Whether an incoming email may become an Update. People and lists pass (the Updates policy
 * judges them). An automated notice passes only when final triage shows a deadline with a
 * consequence, or it concerns scheduling (a dated booking can become a calendar event);
 * until triage is final it waits. Rule-based triage that settled bulk mail without AI on purpose
 * is final: no AI pass will follow, so waiting for one would only hold the Updates queue.
 * A sender the user chose to have read with AI passes like a person.
 */
export function automatedNoticeUpdateGate(row: Parameters<typeof senderFieldsFromRow>[0] & {
  triage_disposition?: string | null; triage_queue?: string | null; triage_source?: string | null; triage_priority?: string | null; triage_due_at?: string | null;
  triage_decision_evidence?: unknown; sender_reads_with_ai?: boolean;
}, labelSlugs: readonly string[], waitedMs: number): "allow" | "defer" | "skip" {
  if (row.sender_reads_with_ai || emailSenderKind(senderFieldsFromRow(row)) !== "automated") return "allow";
  const awaitingAi = row.triage_source === "fallback" && !fallbackTriageIsFinal(row.triage_decision_evidence);
  if (!row.triage_queue || awaitingAi) return waitedMs < AUTOMATED_UPDATE_TRIAGE_WAIT_MS ? "defer" : "skip";
  if (row.triage_disposition && row.triage_disposition !== "inbox") return "skip";
  if (row.triage_queue === "fyi") return "skip";
  if (labelSlugs.includes("scheduling")) return "allow";
  return pressingNotice({ verificationMatched: Boolean(row.verification_matched),
    triage: { priority: row.triage_priority, flags: row.triage_flags, dueAt: row.triage_due_at } }) ? "allow" : "skip";
}

/** A fallback triage marked "not_required" was settled without AI on purpose; none will follow. */
function fallbackTriageIsFinal(evidence: unknown) {
  return typeof evidence === "object" && evidence !== null && (evidence as { reviewState?: unknown }).reviewState === "not_required";
}

/**
 * A notice with a hard deadline (due date or deadline flag) and a real consequence
 * (priority above low, or a risk flag). Verification and marketing mail never qualify.
 */
export function pressingNotice(mail: Pick<SenderFields, "verificationMatched"> & { triage: { priority?: string | null; flags?: readonly string[] | null; dueAt?: string | null } }) {
  const flags = mail.triage.flags ?? [];
  const deadline = Boolean(mail.triage.dueAt) || (flags.includes("deadline") && flags.includes("risk"));
  return deadline && !mail.verificationMatched && !flags.includes("marketing") &&
    (mail.triage.priority !== "low" || flags.includes("risk"));
}
