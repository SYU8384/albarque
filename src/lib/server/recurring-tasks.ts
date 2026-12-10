import { recurringSourceHas, type RecurringTaskSource, type RecurringTaskMatch, type RecurringTask, type RecurringTaskRun } from "@/lib/recurring-tasks";
import { recurringEmailReport } from "./recurring-email-report";
import { readRecurringReferenceFiles, recurringKnowledgeReport } from "./recurring-knowledge-report";
import { encryptForUser } from "./user-data-keys";
import { readRecurringRunEvidence, readRecurringPrivateSnapshot } from "./recurring-run-evidence";
import { rankRecurringFindings } from "./recurring-finding-ranking";
import { searchRecurringTask } from "./recurring-task-search";
import { createSupabaseAdmin } from "./supabase-admin";
import { canRunAiJob, aiTemporarilyUnavailable } from "./ai-capabilities";

type DB = ReturnType<typeof createSupabaseAdmin>;
type Claim = { source: RecurringTaskSource; since_at: string | null; run_id: string; user_id: string; query: string; lease_token: string; created_at: string; reference_file_ids?: string[] };
const taskFields = "id,revision,title,query,source,reference_file_ids,time_zone,local_time,weekdays,paused,next_due_at,requested_at";

export function recurringTasksEnabled() {
  const flag = process.env.ALBARQUE_RECURRING_TASKS?.trim();
  return !flag || flag === "true";
}

export async function listRecurringTasks(userId: string, db: DB = createSupabaseAdmin()) {
  const { data, error } = await db.from("manager_recurring_tasks").select(taskFields)
    .eq("user_id", userId).order("created_at").limit(5);
  if (error) throw new Error("RECURRING_TASKS_READ_FAILED");
  const tasks = data as RecurringTask[];
  const ids = [...new Set(tasks.flatMap(task => task.reference_file_ids ?? []))];
  const { data: fileRows, error: fileError } = ids.length
    ? await db.from("knowledge_files").select("id,title").eq("user_id", userId).in("id", ids)
    : { data: [], error: null };
  if (fileError) throw new Error("RECURRING_REFERENCE_UNAVAILABLE");
  return Promise.all(tasks.map(async task => {
    const records = () => db.from("manager_recurring_task_runs").select("id,created_at,outcome,source,matches,report_ciphertext,reference_file_ids")
      .eq("user_id", userId).eq("task_id", task.id);
    const [newest, history] = await Promise.all([
      db.from("manager_recurring_task_runs").select("created_at").eq("user_id", userId).eq("task_id", task.id)
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
      records().eq("revision", task.revision).order("created_at", { ascending: false }).limit(5),
    ]);
    if (newest.error || history.error) throw new Error("RECURRING_TASK_RUN_READ_FAILED");
    // The manual cooldown spans revisions, while visible results belong to the current instruction.
    const nextManualRun = newest.data ? new Date(Date.parse(newest.data.created_at) + 15 * 60_000).toISOString() : undefined;
    const [latest_run, ...previous_runs] = await Promise.all((history.data ?? []).map(row => readRecurringRunEvidence(userId, row as RecurringTaskRun, db)));
    return { ...task, ...(task.reference_file_ids?.length ? { referenceFiles: fileRows?.filter(file => task.reference_file_ids?.includes(file.id)) ?? [] } : {}), latest_run, previous_runs, next_manual_run_at: nextManualRun };
  }));
}

type RunResult =
  | { kind: "web"; matches: RecurringTaskMatch[] }
  | { kind: "private"; report: Awaited<ReturnType<typeof recurringEmailReport>> }
  | { kind: "failed" };

async function finishRun(db: DB, claim: Claim, result: RunResult) {
  const lease = { p_run: claim.run_id, p_lease: claim.lease_token };
  const finished = result.kind === "private"
    ? await db.rpc(claim.source === "email" && !claim.reference_file_ids?.length ? "om_finish_recurring_email_report" : "om_finish_recurring_private_report", {
      ...lease, p_report: result.report.ciphertext, p_has_matches: result.report.hasMatches,
    })
    : await db.rpc("om_finish_recurring_task", {
      ...lease, p_matches: result.kind === "web" ? result.matches : null,
    });
  if (finished.error) throw new Error("RECURRING_TASK_FINISH_FAILED");
  return finished.data === true;
}

async function runSelectedSources(claim: Claim, input: { userId: string; runId: string; query: string; signal: AbortSignal }, db: DB) {
  const { source, since_at: since, created_at: until } = claim;
  const emailSelected = recurringSourceHas(source, "email");
  if (emailSelected && !since) throw new Error("RECURRING_MAIL_WINDOW_MISSING");

  const ids = claim.reference_file_ids ?? [];
  const references = ids.length ? await readRecurringReferenceFiles(input.userId, ids, input.query, db) : [];
  const includeLibrary = recurringSourceHas(source, "knowledge");
  // Only the written task instructions reach public search. Private evidence is retrieved separately.
  const otherSources = Promise.all([
    recurringSourceHas(source, "web")
      ? searchRecurringTask(input).then(hits => rankRecurringFindings({ ...input, usePrivateContext: includeLibrary, referenceFiles: references }, hits))
      : [],
    includeLibrary || references.length ? recurringKnowledgeReport({ ...input, includeLibrary, references }, db) : [],
  ]);
  const emailReport = emailSelected && since
    ? recurringEmailReport({ ...input, since, until, references, beforePublish: () => otherSources }, db)
    : undefined;
  const [[web, knowledge], email] = await Promise.all([otherSources, emailReport]);
  const mail = email ? await readRecurringPrivateSnapshot(input.userId, "email", email.ciphertext, db) : undefined;
  input.signal.throwIfAborted();
  const matches = [...(mail?.matches ?? []), ...web, ...knowledge];
  const snapshot = { report: mail?.report ?? "", matches };
  const ciphertext = await encryptForUser(input.userId, JSON.stringify(snapshot), db);
  if (!ciphertext.startsWith("om_enc:v1:")) throw new Error("RECURRING_REPORT_ENCRYPTION_FAILED");
  return { ciphertext, hasMatches: matches.length > 0 };
}

export async function drainRecurringTasks(signal: AbortSignal, database?: DB) {
  if (!recurringTasksEnabled() || await aiTemporarilyUnavailable()) return { processed: 0 };
  const db = database ?? createSupabaseAdmin();
  let processed = 0;
  for (let count = 0; count < 3 && !signal.aborted; count++) {
    const { data, error } = await db.rpc("om_claim_recurring_task_v3", { p_include_email: true, p_include_multi_source: true });
    if (error) throw new Error("RECURRING_TASK_CLAIM_FAILED");
    const claim = (data as Claim[] | null)?.[0];
    if (!claim) break;

    let result: RunResult = { kind: "failed" };
    let stage = "ai_eligibility";
    try {
      if (await canRunAiJob(claim.user_id, claim.created_at, db)) {
        const input = {
          userId: claim.user_id,
          runId: claim.run_id,
          query: claim.query,
          signal: AbortSignal.any([signal, AbortSignal.timeout(105_000)]),
        };
        if (claim.source === "email" && !claim.reference_file_ids?.length) {
          stage = "email_report";
          if (!claim.since_at) throw new Error("RECURRING_MAIL_WINDOW_MISSING");
          const report = await recurringEmailReport({ ...input, since: claim.since_at, until: claim.created_at }, db);
          result = { kind: "private", report };
        } else if (claim.source === "web" && !claim.reference_file_ids?.length) {
          stage = "public_search";
          const findings = await searchRecurringTask(input);
          stage = "finding_ranking";
          const matches = await rankRecurringFindings(input, findings);
          result = { kind: "web", matches };
        } else {
          stage = "selected_sources";
          result = { kind: "private", report: await runSelectedSources(claim, input, db) };
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === "RECURRING_NOTE_LOOKUP_FAILED") stage = "career_note_lookup";
    }
    if (signal.aborted || !recurringTasksEnabled()) break;
    if (result.kind === "failed") console.warn("[recurring-tasks] run failed", { runId: claim.run_id, stage });
    if (await finishRun(db, claim, result)) processed++;
  }
  return { processed };
}
