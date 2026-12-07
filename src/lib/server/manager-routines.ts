import {
  nextRoutineRunAt,
  normalizeEmailBriefingSettings,
  type EmailBriefingSettings,
  type ManagerRoutine,
  type ManagerRoutineRun
} from "@/lib/manager-routines";
import { generateEmailSummaryReport } from "./email-summaries";
import { validateBriefingSelection } from "./briefing-selection";
import type { EmailSummaryReport } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { requireAiAccess } from "./ai-capabilities";
import { appendManagerConversationMessage, updateManagerConversation } from "./manager-conversations";

type RoutineRow = {
  id: string;
  user_id: string;
  kind: "email_briefing";
  title: string;
  description: string;
  status: "active" | "paused";
  settings_json: unknown;
  conversation_id: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_run_status: "succeeded" | "failed" | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

type RoutineRunRow = {
  id: string;
  routine_id: string;
  status: "running" | "succeeded" | "failed";
  started_at: string;
  completed_at: string | null;
  email_summary_report_id: string | null;
  error_message: string | null;
};

export async function listManagerRoutines(userId: string, includeDeleted = false): Promise<ManagerRoutine[]> {
  const db = createSupabaseAdmin() as any;
  const { data, error } = await db.from("manager_routines")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: RoutineRow) => routineFromRow(row)).filter((routine: ManagerRoutine) => includeDeleted || !routine.deletedAt);
}

export async function getManagerRoutine(userId: string, routineId: string): Promise<ManagerRoutine | null> {
  const db = createSupabaseAdmin() as any;
  const { data, error } = await db.from("manager_routines").select("*").eq("user_id", userId).eq("id", routineId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? routineFromRow(data as RoutineRow) : null;
}

export async function updateManagerRoutine(
  userId: string,
  routineId: string,
  input: Partial<{ title: string; description: string; status: "active" | "paused"; settings: EmailBriefingSettings }>
) {
  const current = await getManagerRoutine(userId, routineId);
  if (!current || current.deletedAt) throw new Error("Briefing not found.");
  const settings = input.settings ? normalizeEmailBriefingSettings(input.settings) : current.settings;
  if (input.settings !== undefined || input.description !== undefined || input.status === "active") {
    settings.selection = await validateBriefingSelection(userId, input.description !== undefined ? cleanDescription(input.description) : current.description, settings);
  }
  const changes: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.title !== undefined) changes.title = cleanTitle(input.title) || current.title;
  if (input.description !== undefined) changes.description = cleanDescription(input.description) || current.description;
  if (input.status !== undefined) changes.status = input.status;
  if (input.settings !== undefined) {
    changes.settings_json = settings;
    changes.next_run_at = nextRoutineRunAt(settings);
  } else if (input.status === "active" && current.status !== "active") {
    changes.next_run_at = nextRoutineRunAt(settings);
  }
  const db = createSupabaseAdmin() as any;
  const { data, error } = await db.from("manager_routines")
    .update(changes)
    .is("settings_json->>deletedAt", null)
    .or(unlockedRoutineFilter())
    .eq("user_id", userId)
    .eq("id", routineId)
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Could not update routine.");
  if (data.conversation_id && input.title !== undefined) {
    await updateManagerConversation(userId, data.conversation_id, { title: data.title });
  }
  return routineFromRow(data as RoutineRow);
}

// Keep the durable schedule record, run ledger, reports and conversation together.
// The existing JSON settings store carries a tombstone; paused rows cannot be claimed.
export async function deleteManagerRoutine(userId: string, routineId: string) {
  const db = createSupabaseAdmin() as any;
  const current = await getManagerRoutine(userId, routineId);
  if (!current) return false;
  if (current.deletedAt) return true;
  const { data, error } = await db.from("manager_routines")
    .update({ status: "paused", next_run_at: null, updated_at: new Date().toISOString(),
      settings_json: { ...current.settings, deletedAt: new Date().toISOString() } })
    .eq("user_id", userId).eq("id", routineId).eq("updated_at", current.updatedAt)
    .is("settings_json->>deletedAt", null).or(unlockedRoutineFilter())
    .select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) {
    // Concurrent repeated deletion is successful; an executing briefing must finish first.
    if ((await getManagerRoutine(userId, routineId))?.deletedAt) return true;
    throw new Error("This briefing is running or has changed. Wait for it to finish and try again.");
  }
  return true;
}

function unlockedRoutineFilter() {
  // Match the dispatcher's existing 15-minute stale-claim recovery window,
  // including manual runs of paused schedules after a server interruption.
  return `locked_at.is.null,locked_at.lt.${new Date(Date.now() - 15 * 60 * 1000).toISOString()}`;
}

function deletedAt(settings: unknown): string | undefined {
  const value = settings && typeof settings === "object" ? (settings as Record<string, unknown>).deletedAt : undefined;
  return typeof value === "string" && value ? value : undefined;
}

export async function listManagerRoutineRuns(userId: string, routineId: string): Promise<ManagerRoutineRun[]> {
  const db = createSupabaseAdmin() as any;
  const { data, error } = await db.from("manager_routine_runs")
    .select("id,routine_id,status,started_at,completed_at,email_summary_report_id,error_message")
    .eq("user_id", userId)
    .eq("routine_id", routineId)
    .order("started_at", { ascending: false })
    .limit(10);
  if (error) throw new Error(error.message);
  return (data ?? []).map(runFromRow);
}

export async function runEmailBriefingRoutine(userId: string, routine: ManagerRoutine, claimedBy?: string) {
  if (routine.deletedAt) throw new Error("This briefing was deleted.");
  await validateBriefingSelection(userId, routine.description, routine.settings);
  await requireAiAccess(userId);
  const db = createSupabaseAdmin() as any;
  // Scheduled work already owns a claim. Manual runs acquire the same lock so
  // deletion/editing and generation cannot pass each other with stale settings.
  const workerId = claimedBy ?? crypto.randomUUID();
  let claim = db.from("manager_routines").update({ locked_at: new Date().toISOString(), locked_by: workerId })
    .eq("user_id", userId).eq("id", routine.id).eq("updated_at", routine.updatedAt)
    .is("settings_json->>deletedAt", null);
  claim = claimedBy ? claim.eq("locked_by", claimedBy).eq("status", "active") : claim.or(unlockedRoutineFilter());
  const { data: owned, error: claimError } = await claim.select("id").maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!owned) throw new Error("This briefing is running or has changed. Refresh and try again.");
  try {
    const { data: run, error: runError } = await db.from("manager_routine_runs")
      .insert({ user_id: userId, routine_id: routine.id, status: "running" })
      .select("id,routine_id,status,started_at,completed_at,email_summary_report_id,error_message")
      .single();
    if (runError || !run) throw new Error(runError?.message ?? "Could not start briefing routine.");
    try {
      const coveredThrough = new Date().toISOString();
      const report = await generateEmailSummaryReport(userId, {
        origin: "automatic",
        until: coveredThrough,
        settings: routine.settings,
        instructions: routine.description,
        ...(routine.lastRunAt ? { since: routine.lastRunAt } : {})
      });
      const completedAt = new Date().toISOString();
      await checkedRoutineWrite(db.from("manager_routine_runs").update({
        status: "succeeded",
        completed_at: completedAt,
        email_summary_report_id: report.id
      }).eq("id", run.id).eq("user_id", userId));
      await checkedOwnedRoutineWrite(db.from("manager_routines").update({
        last_run_at: coveredThrough,
        last_run_status: "succeeded",
        last_error: null,
        next_run_at: nextRoutineRunAt(routine.settings),
        updated_at: completedAt
      }).eq("id", routine.id).eq("user_id", userId).eq("locked_by", workerId).select("id").maybeSingle());
      if (routine.conversationId) {
        await appendManagerConversationMessage(userId, routine.conversationId, "assistant", briefingMessage(report, routine.settings), {
          briefing: { routineRunId: run.id as string, reportId: report.id as string }
        });
      }
      return { run: { ...runFromRow(run as RoutineRunRow), status: "succeeded" as const, completedAt, reportId: report.id }, report };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const completedAt = new Date().toISOString();
      await checkedRoutineWrite(db.from("manager_routine_runs").update({ status: "failed", completed_at: completedAt, error_message: message.slice(0, 500) })
        .eq("id", run.id).eq("user_id", userId));
      await checkedRoutineWrite(db.from("manager_routines").update({
        last_run_status: "failed",
        last_error: message.slice(0, 500),
        next_run_at: nextRoutineRunAt(routine.settings),
        updated_at: completedAt
      }).eq("id", routine.id).eq("user_id", userId).eq("locked_by", workerId));
      throw error;
    }
  } finally {
    await checkedRoutineWrite(db.from("manager_routines").update({ locked_at: null, locked_by: null })
      .eq("user_id", userId).eq("id", routine.id).eq("locked_by", workerId));
  }
}

function routineFromRow(row: RoutineRow): ManagerRoutine {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    status: row.status,
    ...(deletedAt(row.settings_json) ? { deletedAt: deletedAt(row.settings_json) } : {}),
    settings: normalizeEmailBriefingSettings(row.settings_json),
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
    ...(row.next_run_at ? { nextRunAt: row.next_run_at } : {}),
    ...(row.last_run_at ? { lastRunAt: row.last_run_at } : {}),
    ...(row.last_run_status ? { lastRunStatus: row.last_run_status } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function runFromRow(row: RoutineRunRow): ManagerRoutineRun {
  return {
    id: row.id,
    routineId: row.routine_id,
    status: row.status,
    startedAt: row.started_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.email_summary_report_id ? { reportId: row.email_summary_report_id } : {}),
    ...(row.error_message ? { error: row.error_message } : {})
  };
}

function cleanTitle(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 120) : "";
}

function cleanDescription(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 1000) : "";
}

function briefingMessage(
  report: EmailSummaryReport,
  settings: EmailBriefingSettings
) {
  const locale = settings.language === "default" ? undefined : settings.language;
  const formatDate = (value: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(value));
    } catch {
      return value;
    }
  };
  const sections = report.groups
    .filter((group) => group.items.length > 0 || group.topics?.length)
    .map((group) => {
      const items = group.topics ? group.topics.map(topic => [`- **${topic.title.replace(/[\[\]*]/g, "")}**: ${topic.summary}`, (topic.sources ?? []).map((source, index) => `[${index + 1}](/inbox?message=${encodeURIComponent(source.messageId)})`).join(" ")].filter(Boolean).join("\n")).join("\n") : group.items
        .map((item) => {
          const lines = [`- **${item.subject}** — ${item.fromEmail}, ${formatDate(item.receivedAt)}`];
          if (item.summary && item.summary !== item.subject) lines.push(`  ${item.summary}`);
          if (item.suggestedAction) lines.push(`  → ${item.suggestedAction}`);
          return lines.join("\n");
        })
        .join("\n");
      return [`## ${group.label} (${group.totalItems ?? group.topics?.reduce((count, topic) => count + topic.sourceMessageIds.length, 0) ?? group.items.length})`, group.summary, items].filter(Boolean).join("\n");
    });
  return [`# ${report.title}`, report.overview, ...sections].filter(Boolean).join("\n\n");
}

async function checkedRoutineWrite(query: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await query;
  if (error) throw new Error(`Could not persist briefing state: ${error.message}`);
}

async function checkedOwnedRoutineWrite(query: PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const result = await query;
  if (result.error) throw new Error(`Could not persist briefing state: ${result.error.message}`);
  if (!result.data) throw new Error("Briefing execution ownership changed before completion.");
}
