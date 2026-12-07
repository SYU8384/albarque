import { boundTriagePassages, currentTriageEvidence, type TriageEvidencePacket, type TriageEvidenceSource } from "@/lib/email-triage-evidence";
import type { InboundEmailEvent } from "@/lib/types";
import type { ConversationSnapshot } from "./email-conversation-lifecycle";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";
import { evidencePacketCurrent, retrieveEmailEvidence, type EmailEvidenceRevision } from "./email-evidence";
import { createSupabaseAdmin } from "./supabase-admin";
import { loadReviewAttachments } from "./sent-review-attachments";

type DB = ReturnType<typeof createSupabaseAdmin>;

export async function prepareInboxTriageEvidence(
  userId: string, message: EmailMessageTriageRow, event: InboundEmailEvent,
  conversation: ConversationSnapshot | null, db: SupabaseLike,
): Promise<{ packet: TriageEvidencePacket; relatedRevision?: EmailEvidenceRevision }> {
  const current = currentTriageEvidence(event);
  const previous = conversation?.context.messages.filter(item => item.id !== message.id) ?? [];
  const thread = previous.slice(-5).map((item): TriageEvidenceSource => ({
    id: "thread:" + item.id, kind: "thread", title: item.sender, direction: item.direction, receivedAt: item.receivedAt, text: boundTriagePassages(item.body, 2000),
  }));
  const expectedAttachments = event.attachments.filter(attachment => attachment.disposition !== "inline");
  const dbWithStorage = db as DB;
  const [attachments, related] = await Promise.all([
    expectedAttachments.length ? loadReviewAttachments(userId, message.id, dbWithStorage).catch(() => undefined) : Promise.resolve([]),
    message.account_id ? retrieveEmailEvidence(userId, { query: event.subject + " " + current.sources[0].text.slice(0, 1200),
      seedIds: [message.id], automatic: true }, dbWithStorage).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const documents = (attachments ?? []).slice(0, 3).flatMap((attachment): TriageEvidenceSource[] => {
    if (attachment.status !== "read") return [];
    const text = attachment.sections.map(section => section.text).join("\n");
    return [{ id: "attachment:" + attachment.attachmentId, kind: "attachment", title: attachment.filename.slice(0, 180), text: boundTriagePassages(text, 3000) }];
  });
  const threadIds = new Set([message.id, ...previous.map(item => item.id)]);
  const history = (related?.sources ?? []).filter(item => item.account_id === message.account_id && !threadIds.has(item.id))
    .slice(0, 3);
  const historySources = history.map((item): TriageEvidenceSource => ({
    id: "related:" + item.id, kind: "related", title: item.subject, direction: item.direction === "outgoing" ? "outgoing" : "incoming",
    text: boundTriagePassages(item.text_body, 1600),
  }));
  const linked = await linkedWorkspaceEvidence(userId, [message.id, ...history.map(item => item.id)], db);
  return {
    packet: {
      sources: [...current.sources, ...thread, ...documents, ...historySources, ...linked],
      coverage: {
        current: current.coverage,
        conversation: (!conversation || conversation.context.complete) && previous.length <= thread.length &&
          previous.every(item => item.body.length <= 2000) ? "complete" : "partial",
        attachments: attachments && documents.length === expectedAttachments.length &&
          attachments.every(item => item.status === "read" && !item.truncated &&
            item.sections.reduce((length, section) => length + section.text.length + 1, 0) <= 3000) ? "complete" : "partial",
        related: related ? "checked" : "unavailable",
      },
    },
    ...(related && history.length ? { relatedRevision: related } : {}),
  };
}

export async function assertInboxRelatedEvidenceCurrent(userId: string, revision: EmailEvidenceRevision, db: SupabaseLike) {
  if (!await evidencePacketCurrent(userId, revision, true, db as DB)) throw new Error("Inbox evidence changed during triage. Retry with current evidence.");
}


async function linkedWorkspaceEvidence(userId: string, emailIds: string[], db: SupabaseLike): Promise<TriageEvidenceSource[]> {
  try {
    const links = await db.from("workspace_object_source_refs").select("object_type,object_id")
      .eq("user_id", userId).in("email_message_id", emailIds).in("object_type", ["calendar_item", "project"]).limit(8);
    if (links.error) return [];
    const ids = (kind: string) => [...new Set((links.data ?? []).filter(link => link.object_type === kind).map(link => link.object_id))].slice(0, 3);
    const calendarIds = ids("calendar_item"), projectIds = ids("project");
    const [calendar, projects] = await Promise.all([
      calendarIds.length ? db.from("workspace_calendar_items").select("id,title,starts_at,ends_at,location").eq("user_id", userId).in("id", calendarIds) : null,
      projectIds.length ? db.from("workspace_plans").select("id,title,status").eq("user_id", userId).in("id", projectIds) : null,
    ]);
    return [
      ...(calendar?.data ?? []).map((row): TriageEvidenceSource => ({
        id: "calendar:" + row.id, kind: "calendar", title: row.title,
        text: [row.title, row.starts_at, row.ends_at, row.location].filter(Boolean).join("\n").slice(0, 600),
      })),
      ...(projects?.data ?? []).map((row): TriageEvidenceSource => ({
        id: "project:" + row.id, kind: "project", title: row.title, text: [row.title, row.status].join("\n").slice(0, 600),
      })),
    ];
  } catch { return []; }
}
