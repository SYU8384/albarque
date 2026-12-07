import { createHash } from "node:crypto";
import { updateActionSources } from "@/lib/shared-update-actions";
import { updateTodoPending } from "@/lib/update-todo";
import type { ChatMessage, WorkspaceTask } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { getTaskNote, saveTaskNote, TaskNoteError } from "./task-notes";

export class UpdateTodoError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const taskFields = "id,title,status,completed_at,updated_at,blocked_reason,source_email_message_id,deadline_date,deadline_at";

export async function saveUpdateTodo(userId: string, input: unknown, db = createSupabaseAdmin()): Promise<WorkspaceTask> {
  const draft = input as { messageId?: unknown; title?: unknown; notes?: unknown; emailId?: unknown; deadline?: unknown } | null;
  if (typeof draft?.messageId !== "string" || !uuid.test(draft.messageId)
    || typeof draft.title !== "string" || !draft.title.trim() || draft.title.length > 240
    || typeof draft.notes !== "string" || draft.notes.length > 20000
    || (draft.emailId !== undefined && (typeof draft.emailId !== "string" || !uuid.test(draft.emailId)))
    || (draft.deadline !== undefined && (typeof draft.deadline !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?/.test(draft.deadline)
      || !Number.isFinite(Date.parse(draft.deadline))))) {
    throw new UpdateTodoError("Enter a valid to-do title and notes.");
  }

  const messageId = draft.messageId.toLowerCase();
  const emailId = typeof draft.emailId === "string" ? draft.emailId.toLowerCase() : undefined;
  const deadline = typeof draft.deadline === "string" ? draft.deadline : undefined;
  const deadlineDate = deadline && /^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline : undefined;
  const deadlineAt = deadline && !deadlineDate ? new Date(deadline).toISOString() : undefined;
  const { data: message, error: messageError } = await db.from("manager_conversation_messages")
    .select("metadata").eq("user_id", userId).eq("id", messageId).eq("role", "assistant").maybeSingle();
  if (messageError) throw new UpdateTodoError("Could not load this update.", 503);
  const metadata = message?.metadata as Partial<ChatMessage> | undefined;
  if (!(metadata?.proactive || metadata?.updateFinding || (emailId && metadata?.todayReview))) {
    throw new UpdateTodoError("Update not found.", 404);
  }
  if (emailId && !updateActionSources(metadata as ChatMessage).includes(emailId)) {
    throw new UpdateTodoError("Email source not found for this message.", 404);
  }

  // One task per update. The stable owner-scoped ID makes retries converge, including a lost response.
  const hex = createHash("sha256").update(JSON.stringify(["albarque-update-todo", userId, messageId, ...(emailId ? [emailId] : [])])).digest("hex");
  const id = [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16), "a" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
  const { data: inserted, error: insertError } = await db.from("workspace_tasks").upsert({
    id, user_id: userId, title: draft.title.trim(), status: "waiting", owner: "user", blocked_reason: updateTodoPending,
    source_type: "update", source_id: messageId,
    ...(emailId ? { source_email_message_id: emailId } : {}),
    ...(deadlineDate ? { deadline_date: deadlineDate } : {}),
    ...(deadlineAt ? { deadline_at: deadlineAt } : {}),
  }, { onConflict: "id", ignoreDuplicates: true }).select(taskFields).maybeSingle();
  if (insertError) throw new UpdateTodoError("Could not save this to-do.", 503);
  const existing = inserted ? undefined : await db.from("workspace_tasks").select(taskFields)
    .eq("user_id", userId).eq("id", id).eq("source_type", "update").eq("source_id", messageId).maybeSingle();
  let task = inserted ?? existing?.data;
  if (!task || existing?.error) throw new UpdateTodoError("Could not load the saved to-do.", 503);

  // The existing task-note store uses the task ID as its note ID. Retry repairs a missing note.
  if (task.blocked_reason === updateTodoPending && !await getTaskNote(userId, id, db)) {
    try {
      await saveTaskNote(userId, id, { notes: draft.notes.trim(), expectedNoteUpdatedAt: null }, db);
    } catch (error) {
      if (!(error instanceof TaskNoteError) || error.status !== 409 || !await getTaskNote(userId, id, db)) {
        throw new UpdateTodoError("Could not save the notes. Try saving this to-do again.", 503);
      }
    }
  }
  if (task.blocked_reason === updateTodoPending) {
    const { data: ready, error } = await db.from("workspace_tasks")
      .update({ status: "open", blocked_reason: "", updated_at: new Date().toISOString() })
      .eq("user_id", userId).eq("id", id).eq("blocked_reason", updateTodoPending).select(taskFields).maybeSingle();
    if (error) throw new UpdateTodoError("Could not finish saving this to-do. Try again.", 503);
    if (ready) task = ready;
    else {
      const { data, error: readError } = await db.from("workspace_tasks").select(taskFields)
        .eq("user_id", userId).eq("id", id).maybeSingle();
      if (!data || readError) throw new UpdateTodoError("Could not load the saved to-do.", 503);
      task = data;
    }
  }
  return {
    id, title: task.title, status: task.status as WorkspaceTask["status"], owner: "user",
    sourceType: "update", sourceId: messageId, updatedAt: task.updated_at,
    completedAt: task.completed_at ?? undefined,
    sourceEmailMessageId: task.source_email_message_id ?? undefined,
    deadlineDate: task.deadline_date ?? undefined,
    deadlineAt: task.deadline_at ?? undefined,
  };
}
