import { renderReplyPresentation } from "@/lib/email-reply-presentation";
import { normalizeEmailDraftSignature } from "@/lib/email-drafting-preferences";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailDraftState, EmailTriagePriority, EmailTriageQueue } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseLike = Pick<SupabaseClient, "from">;

type EmailReplyStaleReason = "thread_reply" | "queue_change" | null;

export type EmailReplyPacket = {
  id: string;
  messageId: string;
  subject: string;
  fromEmail: string;
  receivedAt: string;
  triageQueue: EmailTriageQueue;
  triagePriority: EmailTriagePriority | null;
  summary: string;
  actionItems: string[];
  draft: {
    state: EmailDraftState;
    revisionCount: number;
    preparedAt: string;
    staleReason: EmailReplyStaleReason;
    staleAt: string | null;
    replyLanguage: string | null;
    bodyPreview: string;
  };
  siblingPacketIds: string[];
};

type EmailDraftRow = {
  id: string;
  message_id: string;
  state: EmailDraftState;
  revision_count: number | null;
  updated_at: string;
  subject: string;
  suggested_reply: string;
  compose_signature?: unknown;
  summary: string;
  action_items: string[] | null;
  stale_reason: "thread_reply" | "queue_change" | null;
  stale_at: string | null;
};

type EmailMessageRow = {
  id: string;
  subject: string;
  sender: string;
  received_at: string;
  triage_queue: EmailTriageQueue | null;
  triage_priority: EmailTriagePriority | null;
  triage_summary: string | null;
  triage_suggested_action: string | null;
};

type SiblingRefRow = { email_message_id: string; proposal_batch_id: string };

/**
 * Surfaces open reply drafts awaiting user approval as "email_reply" packets for
 * the Approvals queue. One packet per actionable email message that has a draft
 * in the `draft` state. Sibling workspace proposal batch ids share the same
 * source email message.
 */
export async function listEmailReplyPackets(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin(),
  options: { limit?: number } = {}
): Promise<EmailReplyPacket[]> {
  const limit = options.limit ?? 40;

  const messages = await checkedArray<EmailMessageRow>(
    db
      .from("email_messages")
      .select("id, subject, sender, received_at, triage_queue, triage_priority, triage_summary, triage_suggested_action")
      .eq("user_id", userId)
      .in("triage_queue", ["needs_reply", "to_do"])
      .order("received_at", { ascending: false })
      .limit(limit)
  );
  if (messages.length === 0) return [];

  const messageIds = messages.map((row) => row.id);
  const drafts = await checkedArray<EmailDraftRow>(
    db
      .from("email_drafts")
      .select("id, message_id, state, revision_count, updated_at, subject, suggested_reply, summary, action_items, stale_reason, stale_at, reply_language, compose_signature")
      .eq("user_id", userId)
      .eq("draft_kind", "reply")
      .eq("state", "draft")
      .in("message_id", messageIds)
      .order("updated_at", { ascending: false })
  );

  const latestByMessage = new Map<string, EmailDraftRow>();
  for (const draft of drafts) {
    if (!latestByMessage.has(draft.message_id)) latestByMessage.set(draft.message_id, draft);
  }

  const siblings = await checkedArray<SiblingRefRow>(
    db
      .from("workspace_object_source_refs")
      .select("email_message_id, proposal_batch_id")
      .eq("user_id", userId)
      .in("email_message_id", messageIds)
      .not("proposal_batch_id", "is", null)
  );
  const siblingMap = new Map<string, string[]>();
  for (const row of siblings) {
    const list = siblingMap.get(row.email_message_id) ?? [];
    if (!list.includes(row.proposal_batch_id)) list.push(row.proposal_batch_id);
    siblingMap.set(row.email_message_id, list);
  }

  return messages
    .filter((message) => latestByMessage.has(message.id))
    .map<EmailReplyPacket>((message) => {
      const draft = latestByMessage.get(message.id)!;
      return {
        id: draft.id,
        messageId: message.id,
        subject: draft.subject || message.subject,
        fromEmail: extractEmailAddress(message.sender),
        receivedAt: message.received_at,
        triageQueue: (message.triage_queue ?? "needs_reply") as EmailTriageQueue,
        triagePriority: message.triage_priority,
        summary: draft.summary,
        actionItems: draft.action_items ?? [],
        draft: {
          state: draft.state,
          revisionCount: draft.revision_count ?? 0,
          preparedAt: draft.updated_at,
          staleReason: draft.stale_reason,
          staleAt: draft.stale_at,
          replyLanguage: (draft as { reply_language?: string | null }).reply_language ?? null,
          bodyPreview: renderReplyPresentation(draft.suggested_reply, draft.compose_signature ? normalizeEmailDraftSignature(draft.compose_signature as Partial<import("@/lib/types").EmailDraftSignature>) : undefined).slice(0, 280)
        },
        siblingPacketIds: siblingMap.get(message.id) ?? []
      };
    });
}

function extractEmailAddress(value: string) {
  const match = value.match(/<([^>]+)>/);
  return (match?.[1] ?? value).trim();
}

async function checked<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function checkedArray<T>(query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  return ((await checked(query)) ?? []) as T[];
}