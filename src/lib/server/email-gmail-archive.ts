import { smtpSenderCheckPendingReason } from "@/lib/smtp-sender-check";
import { writeEmailTriage } from "./email-triage-settlement";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * Mail the User archived or trashed in Gmail itself is handled, so it leaves
 * Needs action here too. The history feed says when a message loses INBOX; this
 * keeps the final state per message across a run of entries, closes the open
 * ones with the reason written on them, and never touches pinned mail or mail
 * the User's rules or manual choices route.
 */

type Db = ReturnType<typeof createSupabaseAdmin>;

export type GmailHistoryLabelEntry = {
  messagesAdded?: Array<{ message?: { id?: string; labelIds?: string[] } }>;
  labelsAdded?: Array<{ message?: { id?: string }; labelIds?: string[] }>;
  labelsRemoved?: Array<{ message?: { id?: string }; labelIds?: string[] }>;
};

/**
 * Gmail message ids that left the Inbox and have not returned, over entries in
 * order. A message that arrives and is archived in one run is included: it was
 * handled before anyone looked.
 */
export function messagesLeftInbox(entries: GmailHistoryLabelEntry[]) {
  const inInbox = new Map<string, boolean>();
  for (const entry of entries) {
    for (const added of entry.messagesAdded ?? []) {
      const id = added.message?.id;
      if (id && added.message?.labelIds) inInbox.set(id, added.message.labelIds.includes("INBOX"));
    }
    for (const change of entry.labelsAdded ?? []) {
      const id = change.message?.id;
      if (id && change.labelIds?.includes("INBOX")) inInbox.set(id, true);
    }
    for (const change of entry.labelsRemoved ?? []) {
      const id = change.message?.id;
      if (id && change.labelIds?.includes("INBOX")) inInbox.set(id, false);
    }
  }
  return [...inInbox].filter(([, inbox]) => !inbox).map(([id]) => id);
}

const CHUNK = 100;

export async function closeMailArchivedInGmail(userId: string, gmailMessageIds: string[], db: Db = createSupabaseAdmin()) {
  return closeMailLeftInbox(userId, "gmail_message_id", gmailMessageIds, "Archived in Gmail.", db);
}

/**
 * Outlook mail that left the Inbox in Outlook itself (archived, moved, deleted
 * or junked there). Graph delta reports it as removed from the Inbox folder;
 * the ids are Albarque message ids. Same exemptions as Gmail.
 */
export async function closeMailRemovedFromOutlookInbox(userId: string, messageIds: string[], db: Db = createSupabaseAdmin()) {
  return closeMailLeftInbox(userId, "id", messageIds, "Moved out of the Inbox in Outlook.", db);
}

/**
 * Mail that left the provider's Inbox in the provider's own apps, for any connected account:
 * Gmail (lost the INBOX label, or went to Trash or Spam), Outlook (removed from the Inbox folder)
 * and IMAP (gone from INBOX). The ids are Albarque message ids.
 */
export async function closeMailRemovedFromProviderInbox(userId: string, transport: string, messageIds: string[], db: Db = createSupabaseAdmin()) {
  const reason = transport === "gmail_api" ? "Archived in Gmail."
    : transport === "graph" ? "Moved out of the Inbox in Outlook."
    : "Moved out of the Inbox in another email app.";
  return closeMailLeftInbox(userId, "id", messageIds, reason, db);
}

async function closeMailLeftInbox(userId: string, column: "gmail_message_id" | "id", ids: string[], reason: string, db: Db) {
  let closed = 0;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const { data, error } = await db.from("email_messages").select("id,triage_user_locked_fields,direction")
      .eq("user_id", userId).in(column, ids.slice(offset, offset + CHUNK))
      .eq("triage_disposition", "inbox").neq("triage_reason", smtpSenderCheckPendingReason).in("triage_queue", ["needs_reply", "to_do", "review"])
      .is("user_pinned_at", null).is("matched_rule_id", null).is("matched_organization_rule_id", null);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Array<{ id: string; triage_user_locked_fields: string[] | null; direction: string | null }>) {
      if (row.direction === "outgoing" || row.triage_user_locked_fields?.some(field => field === "queue" || field === "disposition")) continue;
      try {
        await writeEmailTriage(userId, row.id, { disposition: "archived", reason }, "system", db);
        closed += 1;
      } catch {
        // Changed by the User or the lifecycle meanwhile; leave it as it now is.
      }
    }
  }
  return { closed };
}
