import { requestLapse } from "@/lib/request-expiry";
import { completionPhrase, confirmedRequestReason, confirmedRequestReasonPrefix, isStripeReceipt,
  readConfirmedRequestReason, settlingPhrase, stripeDocumentReceipt, stripeNotificationSender } from "@/lib/request-settlement";
import type { CompletedEmailRequest } from "@/lib/email-types";
import { applyEmailTriageUpdate } from "./email-triage-mutations";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * Closes email requests that can no longer be acted on: an expired one-time
 * link, a passed event, a deadline that is long gone. No model call. It moves
 * the mail to Done with the reason written on it, so nothing is hidden and the
 * User can restore it. Only the User's own mail rules and automation setting
 * are honoured, like every other automatic change to the Inbox.
 */

type Db = ReturnType<typeof createSupabaseAdmin>;

export type OpenRequestRow = {
  id: string;
  account_id: string | null;
  subject: string | null;
  direction: string | null;
  received_at: string;
  conversation_activity_at: string | null;
  triage_priority: string | null;
  triage_flags: string[] | null;
  triage_due_at: string | null;
  triage_suggested_action: string | null;
  triage_user_locked_fields: string[] | null;
};

export type AutomationAccount = { id: string; enabled: boolean; ai_enabled: boolean; status: string; automation_since: string | null };

const columns = "id,account_id,subject,direction,received_at,conversation_activity_at,triage_priority,triage_flags,triage_due_at,triage_suggested_action,triage_user_locked_fields";

/** Rows closed per user per pass, so a large backlog drains over a few passes. */
const CLOSE_LIMIT = 100;

/** The rows the owner's choices let the system close on its own. Pure. */
export function selectEligibleRows<T extends OpenRequestRow>(rows: T[], accounts: AutomationAccount[]): T[] {
  const byId = new Map(accounts.map(account => [account.id, account]));
  return rows.filter(row => {
    if (row.direction === "outgoing") return false;
    if (row.triage_user_locked_fields?.some(field => field === "queue" || field === "disposition")) return false;
    const account = row.account_id ? byId.get(row.account_id) : undefined;
    // The owner turned automation off for this account, or the mail predates it.
    return Boolean(account && account.enabled && account.ai_enabled && account.status === "connected" &&
      !(account.automation_since && Date.parse(row.received_at) < Date.parse(account.automation_since)));
  });
}

/** The rows that lapsed, each with why. Pure. */
export function selectLapsedRequests(rows: OpenRequestRow[], accounts: AutomationAccount[], now: Date, timeZone?: string) {
  const lapsed: { id: string; reason: string }[] = [];
  for (const row of selectEligibleRows(rows, accounts)) {
    const reason = requestLapse({
      subject: row.subject ?? "", activityAt: row.conversation_activity_at ?? row.received_at, dueAt: row.triage_due_at,
      suggestedAction: row.triage_suggested_action, priority: row.triage_priority, flags: row.triage_flags,
      ...(timeZone ? { timeZone } : {}),
    }, now);
    if (reason) lapsed.push({ id: row.id, reason });
  }
  return lapsed;
}

export type SettlementRow = OpenRequestRow & { normalized_from_email: string | null; triage_updated_at?: string | null };
export type LaterMailRow = {
  id: string; normalized_from_email: string | null; subject: string | null; received_at: string;
  triage_summary: string | null; triage_queue: string | null; triage_disposition: string | null; direction: string | null;
  account_id: string | null;
};
const settlementColumns = columns + ",normalized_from_email,triage_updated_at";
const laterColumns = "id,account_id,normalized_from_email,subject,received_at,triage_summary,triage_queue,triage_disposition,direction";

function openRequests(db: Db, userId: string) {
  return db.from("email_messages").select(settlementColumns).eq("user_id", userId).eq("triage_disposition", "inbox")
    .in("triage_queue", ["needs_reply", "to_do"]).is("user_pinned_at", null)
    .is("matched_rule_id", null).is("matched_organization_rule_id", null);
}

function isConfirmationMail(mail: LaterMailRow) {
  return mail.direction !== "outgoing" && mail.triage_queue !== "needs_reply" && mail.triage_queue !== "to_do" &&
    (mail.triage_disposition === "inbox" || mail.triage_disposition === "archived");
}

/**
 * Requests met by a later email from the same sender ("registration complete").
 * Only mail that is not itself a request counts, and only a statement of
 * completion about the same subject matter (see settlingPhrase). Pure.
 */
export function selectSettledRequests(requests: SettlementRow[], later: LaterMailRow[], accounts: AutomationAccount[]) {
  const eligible = new Set(selectEligibleRows(requests, accounts).map(row => row.id));
  const settled: { id: string; reason: string; confirmationId: string; expectedUpdatedAt?: string }[] = [];
  const requestDetails = (request: SettlementRow) => ({
    subject: request.subject ?? "", suggestedAction: request.triage_suggested_action,
    receivedAt: request.received_at, flags: request.triage_flags,
  });
  for (const request of requests) {
    if (!eligible.has(request.id) || !request.normalized_from_email) continue;
    for (const mail of later) {
      if (mail.id === request.id || mail.normalized_from_email !== request.normalized_from_email || !isConfirmationMail(mail)) continue;
      const receipt = { subject: mail.subject ?? "", summary: mail.triage_summary, receivedAt: mail.received_at };
      const stripe = isStripeReceipt(mail.normalized_from_email, receipt.subject);
      // A generic Stripe receipt can acknowledge only one candidate in its mailbox.
      const phrase = stripe
        ? request.account_id === mail.account_id && requests.filter(candidate =>
          candidate.normalized_from_email === stripeNotificationSender && candidate.account_id === mail.account_id &&
          stripeDocumentReceipt(requestDetails(candidate), receipt)).length === 1
          ? stripeDocumentReceipt(requestDetails(request), receipt) : undefined
        : settlingPhrase(requestDetails(request), receipt);
      if (!phrase) continue;
      const reason = stripe ? `${confirmedRequestReasonPrefix}: ${phrase}.`
        : `${confirmedRequestReasonPrefix} (“${phrase.slice(0, 60)}”) shows it was met.`;
      settled.push({ id: request.id, reason, confirmationId: mail.id, expectedUpdatedAt: request.triage_updated_at ?? undefined });
      break;
    }
  }
  return settled;
}

export async function closeSettledRequests(userId: string, now = new Date(), db: Db = createSupabaseAdmin()) {
  const [rows, accounts] = await Promise.all([
    openRequests(db, userId).not("normalized_from_email", "is", null).order("received_at", { ascending: true }).limit(500),
    db.from("email_accounts").select("id,enabled,ai_enabled,status,automation_since").eq("user_id", userId),
  ]);
  if (rows.error) throw new Error(rows.error.message);
  if (accounts.error) throw new Error(accounts.error.message);
  const requests = (rows.data ?? []) as unknown as SettlementRow[];
  const senders = [...new Set(requests.map(row => row.normalized_from_email).filter((sender): sender is string => Boolean(sender)))].slice(0, 25);
  if (!senders.length) return { closed: 0 };
  const earliest = requests.reduce((time, row) => Math.min(time, Date.parse(row.received_at)), Infinity);
  const later = await db.from("email_messages").select(laterColumns).eq("user_id", userId)
    .in("normalized_from_email", senders).gt("received_at", new Date(earliest).toISOString())
    .order("received_at", { ascending: false }).limit(1000);
  if (later.error) throw new Error(later.error.message);
  const settled = selectSettledRequests(requests.filter(row => senders.includes(row.normalized_from_email ?? "")), (later.data ?? []) as unknown as LaterMailRow[],
    (accounts.data ?? []) as AutomationAccount[]);
  return closeConfirmedRequests(userId, settled, now, db);
}

/** Check a newly classified confirmation without waiting for the recovery sweep. */
export async function closeRequestsConfirmedByEmail(userId: string, mail: LaterMailRow, now: Date, db: Db) {
  const sender = mail.normalized_from_email;
  const subject = mail.subject ?? "";
  if (!sender || !isConfirmationMail(mail) || !Number.isFinite(Date.parse(mail.received_at)) ||
      !(isStripeReceipt(sender, subject) || completionPhrase({ subject, summary: mail.triage_summary, receivedAt: mail.received_at }))) return { closed: 0 };
  const [rows, accounts] = await Promise.all([
    openRequests(db, userId).eq("normalized_from_email", sender).lt("received_at", mail.received_at)
      .order("received_at", { ascending: false }).limit(500),
    db.from("email_accounts").select("id,enabled,ai_enabled,status,automation_since").eq("user_id", userId),
  ]);
  if (rows.error) throw new Error(rows.error.message);
  if (accounts.error) throw new Error(accounts.error.message);
  const settled = selectSettledRequests((rows.data ?? []) as unknown as SettlementRow[], [mail],
    (accounts.data ?? []) as AutomationAccount[]);
  return closeConfirmedRequests(userId, settled, now, db);
}

async function closeConfirmedRequests(userId: string, settled: ReturnType<typeof selectSettledRequests>, now: Date, db: Db) {
  let closed = 0;
  for (const { id, reason, confirmationId, expectedUpdatedAt } of settled.slice(0, CLOSE_LIMIT)) {
    try {
      await applyEmailTriageUpdate(userId, id, {
        disposition: "archived",
        reason: confirmedRequestReason(reason, { confirmationId, completedAt: now.toISOString() }),
        expectedUpdatedAt,
      }, "system", db);
      closed += 1;
    } catch {
      // Changed by the User or the lifecycle meanwhile; the next pass sees its new state.
    }
  }
  return { closed };
}

export async function listCompletedEmailRequests(userId: string, db: Db = createSupabaseAdmin()): Promise<CompletedEmailRequest[]> {
  const { data, error } = await db.from("email_messages")
    .select("id,subject,triage_suggested_action,triage_reason,triage_queue,triage_updated_at")
    .eq("user_id", userId).eq("triage_disposition", "archived")
    .in("triage_queue", ["needs_reply", "to_do"])
    .like("triage_reason", confirmedRequestReasonPrefix + "%[confirmation:%]")
    .order("triage_updated_at", { ascending: false, nullsFirst: false }).limit(CLOSE_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).flatMap(row => {
    const completion = readConfirmedRequestReason(row.triage_reason);
    if (!completion) return [];
    return [{
      ...completion,
      id: row.id,
      title: row.triage_suggested_action?.trim() || row.subject,
      queue: row.triage_queue === "needs_reply" ? "needs_reply" as const : "to_do" as const,
      updatedAt: row.triage_updated_at ?? undefined,
    }];
  });
}

async function readOwnerTimeZone(db: Db, userId: string): Promise<string | undefined> {
  try {
    const query = db.from("manager_proactive_settings").select("time_zone").eq("user_id", userId) as unknown as {
      maybeSingle?: () => PromiseLike<{ data?: { time_zone?: string | null } | null }>;
    };
    if (typeof query?.maybeSingle !== "function") return undefined;
    const res = await query.maybeSingle();
    return res?.data?.time_zone ?? undefined;
  } catch {
    return undefined;
  }
}

export async function closeLapsedRequests(userId: string, now = new Date(), db: Db = createSupabaseAdmin()) {
  const [rows, accounts, timeZone] = await Promise.all([
    db.from("email_messages").select(columns).eq("user_id", userId).eq("triage_disposition", "inbox")
      .in("triage_queue", ["needs_reply", "to_do"]).is("user_pinned_at", null)
      .is("matched_rule_id", null).is("matched_organization_rule_id", null)
      .order("received_at", { ascending: true }).limit(500),
    db.from("email_accounts").select("id,enabled,ai_enabled,status,automation_since").eq("user_id", userId),
    readOwnerTimeZone(db, userId),
  ]);
  if (rows.error) throw new Error(rows.error.message);
  if (accounts.error) throw new Error(accounts.error.message);
  const lapsed = selectLapsedRequests((rows.data ?? []) as OpenRequestRow[], (accounts.data ?? []) as AutomationAccount[], now, timeZone).slice(0, CLOSE_LIMIT);
  let closed = 0;
  for (const { id, reason } of lapsed) {
    try {
      await applyEmailTriageUpdate(userId, id, { disposition: "archived", reason: `Closed automatically: ${reason}.` }, "system", db);
      closed += 1;
    } catch {
      // Changed by the User or the lifecycle meanwhile; the next pass sees its new state.
    }
  }
  return { closed };
}
