import { probeDueTriageRoute } from "./email-triage-recovery";
import { getEmailTriageWorkerHealth, processEmailTriageRuleJobs } from "./email-triage";
import { discoverRecentMailTriage } from "./email-recent-triage";
import { runGmailInboundPipeline } from "./email-triage-pipeline";
import { getEmailTriageRuntimeSettings, getEnabledEmailTriageWorkerProfiles } from "./email-triage-runtime-settings";
import { processConfiguredEmailTriageWorkers } from "./email-triage-worker-pools";
import { processEmailWorkExtractionJobs } from "./email-work-store";
import { closeLapsedRequests, closeSettledRequests } from "./email-stale-requests";
import { supersedeLapsedReviewPackets } from "./review-store";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * The one recurring email-triage drain (ADR-0004). The scheduled trigger used
 * to make three requests: the Gmail inbound precheck, the triage workers with
 * rule jobs, and a health read. The two routes call the step functions here;
 * the host Background drain runs all three in one pass.
 */
const STALE_PENDING_MS = 15 * 60_000;
/** Minimum interval between external legacy Gmail API inbound polls on rapid queue wakeups. */
const GMAIL_INBOUND_MIN_INTERVAL_MS = 60_000;
let lastGmailInboundAt: number | undefined;
/** The rule-job limit the scheduled trigger always sent. */
const SCHEDULED_RULE_JOB_LIMIT = 5;

/** Proposal-extraction jobs swept per wave. A job normally runs from its own kick when it is queued. */
const SCHEDULED_WORK_JOB_LIMIT = 5;

/**
 * Picks up proposal-extraction jobs whose own kick failed or was deferred.
 * Drains continuously until no full batch remains or a job fails.
 * A failure here is reported and never fails the triage pass.
 */
export async function runWorkExtractionStep(log: (line: string) => void) {
  try {
    let total = 0;
    for (;;) {
      const results = await processEmailWorkExtractionJobs(SCHEDULED_WORK_JOB_LIMIT);
      total += results.length;
      if (results.length < SCHEDULED_WORK_JOB_LIMIT || results.some((r: { ok?: boolean }) => r.ok === false)) break;
    }
    return total;
  } catch (error) {
    log(`[background-drain] queue=email-triage work_extraction_failed ${error instanceof Error ? error.name : "Error"}`);
    return 0;
  }
}

/** Users with pending suggestions checked per expiry pass. */
const LAPSE_USER_LIMIT = 50;

/**
 * Once an hour, closes pending suggestions whose every item is tied to a date
 * that has passed (see reviewPacketLapsed). No model call. A failure here never
 * fails the triage pass.
 */
export async function runLapsedSuggestionStep(log: (line: string) => void = (line) => console.info(line), now = new Date(), db = createSupabaseAdmin()) {
  if (now.getUTCMinutes() >= 5) return 0;
  try {
    const { data, error } = await db.from("workspace_proposal_batches").select("user_id")
      .in("status", ["pending", "partially_approved"]).limit(5000);
    if (error) throw new Error(error.message);
    const users = [...new Set((data ?? []).map((row: { user_id: string }) => row.user_id))].slice(0, LAPSE_USER_LIMIT);
    let closed = 0;
    for (const userId of users) closed += (await supersedeLapsedReviewPackets(userId, now, db)).closed;
    if (closed) log(`[background-drain] queue=email-triage lapsed_suggestions_closed=${closed}`);
    return closed;
  } catch (error) {
    log(`[background-drain] queue=email-triage lapsed_suggestions_failed ${error instanceof Error ? error.name : "Error"}`);
    return 0;
  }
}

/**
 * Once an hour, closes email requests that can no longer be acted on (an expired
 * one-time link, a passed event, a deadline long gone; see requestLapse). No model
 * call. A failure here never fails the triage pass.
 */
export async function runStaleRequestStep(log: (line: string) => void = (line) => console.info(line), now = new Date(), db = createSupabaseAdmin()) {
  const minute = now.getUTCMinutes();
  if (minute < 10 || minute >= 15) return 0;
  try {
    const { data, error } = await db.from("email_messages").select("user_id")
      .eq("triage_disposition", "inbox").in("triage_queue", ["needs_reply", "to_do"])
      .lt("received_at", new Date(now.getTime() - 86_400_000).toISOString()).limit(5000);
    if (error) throw new Error(error.message);
    const users = [...new Set((data ?? []).map((row: { user_id: string }) => row.user_id))].slice(0, LAPSE_USER_LIMIT);
    let closed = 0;
    for (const userId of users) {
      closed += (await closeSettledRequests(userId, now, db)).closed;
      closed += (await closeLapsedRequests(userId, now, db)).closed;
    }
    if (closed) log(`[background-drain] queue=email-triage stale_requests_closed=${closed}`);
    return closed;
  } catch (error) {
    log(`[background-drain] queue=email-triage stale_requests_failed ${error instanceof Error ? error.name : "Error"}`);
    return 0;
  }
}

/** Snoozes woken per pass; the rest wait one pass (30 s). */
const SNOOZE_WAKE_LIMIT = 500;

/**
 * Ends snoozes whose time has come and stamps when they woke. Runs on every pass
 * for every account, with or without AI: snooze is a user marker, not triage.
 * Inbox reads already show due mail by comparing with now(), so a skipped or
 * failed pass only delays the realtime refresh. Never fails the triage pass.
 */
export async function runSnoozeWakeStep(log: (line: string) => void = (line) => console.info(line), db?: ReturnType<typeof createSupabaseAdmin>) {
  try {
    const { data, error } = await (db ?? createSupabaseAdmin()).rpc("om_wake_snoozed_email", { p_limit: SNOOZE_WAKE_LIMIT });
    if (error) throw new Error(error.message);
    const woken = typeof data === "number" ? data : 0;
    if (woken) log(`[background-drain] queue=email-triage snoozes_woken=${woken}`);
    return woken;
  } catch (error) {
    log(`[background-drain] queue=email-triage snooze_wake_failed ${error instanceof Error ? error.name : "Error"}`);
    return 0;
  }
}

/**
 * Admits a few more messages for owner-requested recent-mail triage before the
 * workers claim. No model call. A failure here never fails the triage pass.
 */
export async function runRecentTriageDiscoveryStep(log: (line: string) => void = (line) => console.info(line)) {
  try {
    return (await discoverRecentMailTriage()).queued;
  } catch (error) {
    log(`[background-drain] queue=email-triage recent_triage_failed ${error instanceof Error ? error.name : "Error"}`);
    return 0;
  }
}

/** Imports pending Gmail mail for legacy connectors and enqueues triage jobs. No model call. */
export async function runGmailInboundStep() {
  const settings = await getEmailTriageRuntimeSettings();
  const workers = await getEnabledEmailTriageWorkerProfiles();
  const gmailResults = await runGmailInboundPipeline(Math.max(1, ...workers.map((worker) => worker.batchSize)));
  return { gmailResults, settings };
}

/**
 * The regular recovery pass: every enabled triage worker, plus approved rule
 * applications, which must advance here too rather than wait for the daily cron.
 */
export async function runTriageWorkersStep(limit: number) {
  await runRecentTriageDiscoveryStep();
  const settings = await getEmailTriageRuntimeSettings();
  const [workerRuns, ruleResults] = await Promise.all([processConfiguredEmailTriageWorkers(), processEmailTriageRuleJobs(limit)]);
  return { workerRuns, ruleResults, settings };
}

/** What the old trigger warned about after each pass. Returns warning codes; never throws. */
export async function triageHealthWarnings(now: () => number = Date.now): Promise<string[]> {
  try {
    const health = await getEmailTriageWorkerHealth();
    const warnings: string[] = [];
    if (health.failed > 0) warnings.push(`failed=${health.failed}`);
    // Only recent dead letters: the all-time total never shrinks, and a permanent
    // warning would hide the next real burst.
    if (health.recentDeadLettered > 0) warnings.push(`deadLettered7d=${health.recentDeadLettered}`);
    const oldest = health.oldestPendingAt ? Date.parse(health.oldestPendingAt) : NaN;
    if (health.pending > 0 && Number.isFinite(oldest) && now() - oldest > STALE_PENDING_MS) warnings.push(`pendingOlderThan15m=${health.pending}`);
    return warnings;
  } catch {
    return ["health_unavailable"];
  }
}

export async function drainEmailTriage(log: (line: string) => void = (line) => console.info(line)): Promise<{ processed: number }> {
  await runSnoozeWakeStep(log);
  const now = Date.now();
  if (lastGmailInboundAt === undefined || now <= lastGmailInboundAt || now - lastGmailInboundAt >= GMAIL_INBOUND_MIN_INTERVAL_MS) {
    await runGmailInboundStep();
    lastGmailInboundAt = Date.now();
  }
  // The desktop's own provider must own a triage worker, or no job is ever claimed.
  if (process.env.ALBARQUE_DESKTOP === "1") {
    try {
      const { syncLocalTriageWorker } = await import("./local-ai");
      const { moved } = await syncLocalTriageWorker();
      if (moved) log(`[background-drain] queue=email-triage local_worker_jobs_moved=${moved}`);
    } catch {
      log("[background-drain] queue=email-triage local_worker_sync_failed");
    }
  }
  try { await probeDueTriageRoute(); }
  catch { log("[background-drain] queue=email-triage recovery_check_deferred"); }
  let { workerRuns, ruleResults } = await runTriageWorkersStep(SCHEDULED_RULE_JOB_LIMIT);
  const MAX_TRIAGE_DRAIN_PASSES = 20;
  const isTransientDeferral = (result: { ok?: boolean; error?: string }) =>
    result.ok === false &&
    typeof result.error === "string" &&
    /^LLM_BLOCKED:\s*(?:automatic_busy|capacity_wait)\b/.test(result.error);
  const countJobs = (runs: typeof workerRuns) => runs.reduce((sum, run) => sum + (Array.isArray(run.results) ? run.results.length : 0), 0);
  const shouldContinueTriage = (runs: typeof workerRuns, pass: number) =>
    pass < MAX_TRIAGE_DRAIN_PASSES &&
    runs.some((run) => typeof run.worker?.batchSize === "number" && run.worker.batchSize > 0 && run.results.length >= run.worker.batchSize) &&
    runs.some((run) => run.results.some((r) => r.ok !== false)) &&
    runs.every((run) => run.results.every((r) => r.ok !== false || isTransientDeferral(r)));

  let jobs = countJobs(workerRuns);
  let pass = 1;
  while (shouldContinueTriage(workerRuns, pass)) {
    workerRuns = await processConfiguredEmailTriageWorkers();
    jobs += countJobs(workerRuns);
    pass += 1;
  }
  const workJobs = await runWorkExtractionStep(log);
  await runLapsedSuggestionStep(log);
  await runStaleRequestStep(log);
  const warnings = await triageHealthWarnings();
  if (warnings.length) log(`[background-drain] queue=email-triage health ${warnings.join(" ")}`);
  return { processed: jobs + ruleResults.length + workJobs };
}
