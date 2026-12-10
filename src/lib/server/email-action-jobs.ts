import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runAgentWorkflow } from "./agent-invocation";
import { createSupabaseAdmin } from "./supabase-admin";
import { generateDraftForEmailMessage } from "./email-drafts";
import { createEmailWorkReviewPacket } from "./email-work-store";
import { upsertWorkspaceObjectSourceRef } from "./workspace-mutation-store";
import { processJobQueue, type JobQueueAdapter } from "./job-queue";

type SupabaseLike = Pick<SupabaseClient, "from">;

// Canonical home is @/lib/types (shared with the client API modules);
// re-exported for existing server importers.
import { emailActionTypes } from "@/lib/types";
import type { EmailActionJob, EmailActionJobStatus, EmailActionType } from "@/lib/types";
export { emailActionTypes };
export type { EmailActionJob, EmailActionType } from "@/lib/types";

type EmailActionJobRow = {
  id: string;
  user_id: string;
  message_id: string;
  action_type: EmailActionType;
  status: EmailActionJobStatus;
  instructions: string | null;
  draft_id: string | null;
  review_batch_id: string | null;
  note_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

type EmailActionMessageRow = {
  id: string;
  work_queue_status: string | null;
};

type EmailResearchMessageRow = {
  id: string;
  subject: string | null;
  sender: string | null;
  received_at: string | null;
  text_body: string | null;
  card_preview: string | null;
};

function emailActionJobFromRow(row: EmailActionJobRow): EmailActionJob {
  return {
    id: row.id,
    messageId: row.message_id,
    actionType: row.action_type,
    status: row.status,
    instructions: row.instructions,
    draftId: row.draft_id,
    reviewBatchId: row.review_batch_id,
    noteId: row.note_id,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

import { requireAiAccess, canRunAiJob, aiTemporarilyUnavailable } from "./ai-capabilities";

export async function dispatchEmailActionJobs(
  userId: string,
  input: { messageIds: string[]; actions: EmailActionType[]; instructions?: string },
  db: SupabaseLike = createSupabaseAdmin()
): Promise<{ jobs: EmailActionJob[] }> {
  await requireAiAccess(userId, db, "email_research");
  const messageIds = Array.from(new Set(input.messageIds));
  if (messageIds.length === 0) {
    throw new Error("Select at least one email.");
  }
  if (input.actions.length === 0) {
    throw new Error("Select at least one action.");
  }

  const messages = await checkedArray<EmailActionMessageRow>(
    db.from("email_messages").select("id, work_queue_status").eq("user_id", userId).in("id", messageIds)
  );
  const queuedIds = new Set(messages.filter((row) => row.work_queue_status).map((row) => row.id));
  const notQueued = messageIds.filter((id) => !queuedIds.has(id));
  if (notQueued.length > 0) {
    throw new Error("Some messages are not in the work queue.");
  }

  const now = new Date().toISOString();
  const inserted = await checkedArray<EmailActionJobRow>(
    db
      .from("email_action_jobs")
      .insert(
        messageIds.flatMap((messageId) =>
          input.actions.map((action) => ({
            user_id: userId,
            message_id: messageId,
            action_type: action,
            status: "queued",
            instructions: input.instructions ?? null,
            created_at: now,
            updated_at: now
          }))
        )
      )
      .select("*")
  );

  return { jobs: inserted.map(emailActionJobFromRow) };
}

export async function processEmailActionJobs(
  limit = 5,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<{ processed: number; results: Array<{ jobId: string; ok: boolean; error?: string }> }> {
  // A provider pause leaves the requests queued; consuming them now would mark them done with no result.
  if (await aiTemporarilyUnavailable("email_research")) return { processed: 0, results: [] };
  const claims = new Map<string, string>();
  // Result links travel to complete() via a per-drain side channel; the public
  // result shape stays { jobId, ok, error? }.
  const jobLinks = new Map<
    string,
    { draft_id?: string; review_batch_id?: string; note_id?: string }
  >();
  const adapter: JobQueueAdapter<EmailActionJobRow> = {
    name: "email-action",
    batchSize: { min: 1, max: 50, default: 5 },
    concurrency: { default: 1, max: 1 },
    // No uncertain inference is replayed. The cutoff exceeds the bounded
    // inference/review budget; complete/fail also check the claim timestamp.
    recover: async () => {
      await checked(db.from("email_action_jobs").update({ status: "failed", error: "Worker interrupted; review the result before starting another action.", updated_at: new Date().toISOString() })
        .eq("status", "running").lte("updated_at", new Date(Date.now() - 30 * 60_000).toISOString()));
    },
    // Select candidates only; each row is flipped to running by prepare, one
    // at a time, so a crashed drain leaves unprocessed rows queued rather
    // than stuck in running. Interrupted active jobs settle through recover.
    claim: async (claimLimit) =>
      checkedArray<EmailActionJobRow>(
        db
          .from("email_action_jobs")
          .select("*")
          .eq("status", "queued")
          .lte("run_after", new Date().toISOString())
          .order("created_at", { ascending: true })
          .limit(claimLimit)
      ),
    prepare: async (job) => {
      const claimedAt = new Date().toISOString();
      const { data: claimed, error: claimError } = await db
        .from("email_action_jobs")
        .update({ status: "running", updated_at: claimedAt })
        .eq("id", job.id)
        .eq("status", "queued")
        .select("id")
        .maybeSingle();
      if (claimError) throw new Error(claimError.message);
      if (claimed) claims.set(job.id, claimedAt);
      return Boolean(claimed);
    },
    process: async (job) => {
      if (!await canRunAiJob(job.user_id, job.created_at, db, "email_research")) return;
      const links = await runEmailActionJob(job, db);
      jobLinks.set(job.id, links);
    },
    complete: async (job) => {
      const completed = await checkedMaybe<{ id: string }>(
        db
          .from("email_action_jobs")
          .update({ status: "succeeded", ...jobLinks.get(job.id), error: null, updated_at: new Date().toISOString() })
          .eq("id", job.id).eq("status", "running").eq("updated_at", claims.get(job.id))
          .select("id").maybeSingle()
      );
      if (!completed) throw new Error("Email action worker interrupted; its claim is no longer active.");
    },
    fail: async (job, classified) => {
      await checked(
        db
          .from("email_action_jobs")
          .update({ status: classified.kind === "llm-blocked" ? "queued" : "failed", error: classified.message, run_after: new Date(Date.now() + 300000).toISOString(), updated_at: new Date().toISOString() })
          .eq("id", job.id).eq("status", "running").eq("updated_at", claims.get(job.id))
      );
    },
  };
  const results = await processJobQueue(adapter, limit);
  return { processed: results.length, results };
}

export async function listEmailActionJobStates(
  userId: string,
  messageIds?: string[],
  db: SupabaseLike = createSupabaseAdmin()
): Promise<EmailActionJob[]> {
  if (messageIds) {
    if (messageIds.length === 0) return [];
    const rows = await checkedArray<EmailActionJobRow>(
      db
        .from("email_action_jobs")
        .select("*")
        .eq("user_id", userId)
        .in("message_id", messageIds)
        .order("created_at", { ascending: false })
    );
    const latest = new Map<string, EmailActionJobRow>();
    for (const row of rows) {
      const key = `${row.message_id}:${row.action_type}`;
      if (!latest.has(key)) latest.set(key, row);
    }
    return Array.from(latest.values()).map(emailActionJobFromRow);
  }

  const active = await checkedArray<EmailActionJobRow>(
    db
      .from("email_action_jobs")
      .select("*")
      .eq("user_id", userId)
      .in("status", ["queued", "running"])
      .order("created_at", { ascending: true })
  );
  return active.map(emailActionJobFromRow);
}

async function runEmailActionJob(
  job: EmailActionJobRow,
  db: SupabaseLike
): Promise<{ draft_id?: string; review_batch_id?: string; note_id?: string }> {
  if (job.action_type === "reply") {
    const draft = await generateDraftForEmailMessage(job.user_id, job.message_id, job.instructions ?? "");
    return { draft_id: draft.id };
  }

  if (job.action_type === "contacts" || job.action_type === "work" || job.action_type === "calendar") {
    const packet = await createEmailWorkReviewPacket(job.user_id, job.message_id, db);
    return { review_batch_id: packet?.id };
  }

  const noteId = await runEmailResearch(job.user_id, job.message_id, job.instructions, db);
  return { note_id: noteId };
}

async function runEmailResearch(
  userId: string,
  messageId: string,
  instructions: string | null,
  db: SupabaseLike
): Promise<string> {
  const message = await checkedMaybe<EmailResearchMessageRow>(
    db
      .from("email_messages")
      .select("id, subject, sender, received_at, text_body, card_preview")
      .eq("user_id", userId)
      .eq("id", messageId)
      .maybeSingle()
  );
  if (!message) {
    throw new Error("Email message not found.");
  }

  const question = instructions?.trim() || "Research this email and summarize what the user should know.";
  const result = await runAgentWorkflow(
    userId,
    {
      mode: "email_research",
      userMessage: question,
      researchEmail: {
        subject: message.subject ?? "",
        from: message.sender ?? "",
        date: message.received_at ?? "",
        excerpt: (message.text_body ?? message.card_preview ?? "").slice(0, 2000),
        question
      }
    }
  );

  if (result.error) {
    throw new Error(result.error);
  }
  const bodyMd = result.reply?.trim();
  if (!bodyMd) {
    throw new Error("Runtime returned no research note.");
  }

  const note = await checkedSingle<{ id: string }>(
    db
      .from("notes")
      .insert({
        user_id: userId,
        folder_path: "Research",
        title: `Research: ${message.subject || "Untitled email"}`,
        note_type: "research",
        body_md: bodyMd,
        frontmatter_json: {
          owner: "agent",
          trustState: "working",
          source: "email_research",
          email_message_id: messageId
        },
        trust_state: "working",
        tags: [],
        created_by: "agent",
        updated_at: new Date().toISOString()
      })
      .select("id")
      .single()
  );

  await upsertWorkspaceObjectSourceRef(
    userId,
    {
      mutationId: `email-research-${randomUUID()}`,
      kind: "create_note",
      operation: "insert",
      objectType: "note",
      objectId: note.id,
      table: "notes"
    },
    { emailMessageId: messageId, relation: "origin" },
    db
  );

  return note.id;
}

async function checked<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function checkedArray<T>(query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  return ((await checked(query)) ?? []) as T[];
}

async function checkedMaybe<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  return checked(query);
}

async function checkedSingle<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const data = await checked(query);
  if (!data) throw new Error("Expected a row but got none.");
  return data;
}
