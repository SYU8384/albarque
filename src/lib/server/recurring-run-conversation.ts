import { createHash } from "node:crypto";
import type { RecurringTaskRun } from "@/lib/recurring-tasks";
import { localizedCopy } from "@/lib/preferences";
import type { AppLocale } from "@/lib/preferences";
import { readRecurringRunEvidence } from "./recurring-run-evidence";
import { messageFromRow } from "./manager-conversations";
import { createSupabaseAdmin } from "./supabase-admin";

type DB = ReturnType<typeof createSupabaseAdmin>;
export type RunTarget = { taskId: string; runId: string };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function parseRunTarget(value: unknown): RunTarget {
  if (!value || typeof value !== "object" || !("taskId" in value) || !("runId" in value) ||
      typeof value.taskId !== "string" || !uuid.test(value.taskId) ||
      typeof value.runId !== "string" || !uuid.test(value.runId)) throw new Error("RUN_INVALID");
  return { taskId: value.taskId.toLowerCase(), runId: value.runId.toLowerCase() };
}

function runObjectId(owner: string, run: string, kind: string, key = "") {
  const h = createHash("sha256").update(JSON.stringify(["recurring-run", owner, run, kind, key])).digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "5" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}

export function runThreadIdentity(userId: string, runId: string) {
  return {
    conversationId: runObjectId(userId, runId, "conversation"),
    seedId: runObjectId(userId, runId, "seed"),
  };
}

async function readRun(userId: string, target: RunTarget, db: DB) {
  const [task, run] = await Promise.all([
    db.from("manager_recurring_tasks").select("title,query,revision,time_zone").eq("user_id", userId).eq("id", target.taskId).maybeSingle(),
    db.from("manager_recurring_task_runs").select("id,revision,created_at,outcome,source,matches,report_ciphertext,reference_file_ids")
      .eq("user_id", userId).eq("task_id", target.taskId).eq("id", target.runId).maybeSingle(),
  ]);
  if (run.error || task.error) throw new Error("RUN_READ_FAILED");
  if (!run.data || !task.data) throw new Error("RUN_MISSING");
  const evidence = await readRecurringRunEvidence(userId, run.data as RecurringTaskRun, db);
  return { timeZone: task.data.time_zone as string, title: task.data.title as string, query: run.data.revision === task.data.revision ? task.data.query as string : undefined,
    createdAt: evidence.created_at, outcome: evidence.outcome, matches: evidence.matches, report: evidence.report, source: evidence.source };
}

export async function resolveRunConversation(userId: string, target: RunTarget, locale: AppLocale, create = true, db = createSupabaseAdmin()) {
  const run = await readRun(userId, target, db);
  return loadRunThread(userId, target, locale, create, db, run);
}

async function loadRunThread(userId: string, target: RunTarget, locale: AppLocale, create: boolean, db: DB, run: Awaited<ReturnType<typeof readRun>>) {
  const { conversationId, seedId } = runThreadIdentity(userId, target.runId);
  if (create) {
    const title = run.title + " · " + new Date(run.createdAt).toISOString().slice(0, 10);
    const convo = await db.from("manager_conversations").upsert({ id: conversationId, user_id: userId, title, title_source: "manual" },
      { onConflict: "id", ignoreDuplicates: true });
    if (convo.error) throw new Error("RUN_CONVERSATION_FAILED");
    const seed = await db.from("manager_conversation_messages").upsert({ id: seedId, user_id: userId, conversation_id: conversationId,
      role: "assistant", body: localizedCopy(locale, "Discuss this run", "讨论本次运行", "この実行について相談") + " · " + run.title,
      metadata: { recurringRun: target } }, { onConflict: "id", ignoreDuplicates: true });
    if (seed.error) throw new Error("RUN_CONVERSATION_FAILED");
  }
  const rows = await db.from("manager_conversation_messages").select("id,role,body,metadata,created_at")
    .eq("user_id", userId).eq("conversation_id", conversationId).order("created_at").order("id");
  if (rows.error) throw new Error("RUN_CONVERSATION_FAILED");
  return { conversationId, seedId, taskTitle: run.title, timeZone: run.timeZone,
    run: { id: target.runId, created_at: run.createdAt, outcome: run.outcome, matches: run.matches, source: run.source, report: run.report },
    messages: (rows.data ?? []).filter(row => row.id !== seedId).map(messageFromRow) };
}

/** Bind follow-up writes to the same owned run that supplied the evidence. */
export async function openRunFollowUp(
  userId: string, target: RunTarget, locale: AppLocale, turnKey: string,
  matchUrl: string | undefined, fence: (() => Promise<void>) | undefined, db: DB,
) {
  const run = await readRun(userId, target, db);
  const selected = matchUrl === undefined ? undefined : run.matches.findIndex(match => match.url === matchUrl);
  if (selected === -1) throw new Error("RUN_MISSING");
  const thread = await loadRunThread(userId, target, locale, true, db, run);
  return {
    run, thread, selected,
    draftFor(sourceIndex: number) {
      const match = run.matches[sourceIndex];
      if (!match) throw new Error("RUN_MISSING");
      const id = runObjectId(userId, target.runId, "draft", JSON.stringify([turnKey, match.url]));
      return {
        id,
        async link() {
          await fence?.();
          const saved = await db.from("manager_conversation_messages").upsert({
            id: runObjectId(userId, target.runId, "draft-link", id),
            user_id: userId, conversation_id: thread.conversationId, role: "assistant",
            body: localizedCopy(locale, "Email draft", "邮件草稿", "メール下書き") + " · " + match.title,
            metadata: { emailDraftId: id, replyTo: { messageId: thread.seedId } },
          }, { onConflict: "id", ignoreDuplicates: true });
          if (saved.error) throw new Error("RUN_CONVERSATION_FAILED");
        },
      };
    },
  };
}
