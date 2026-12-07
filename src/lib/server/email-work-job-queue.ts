import { canAutomateEmail } from "./email-account-policy";
import { wakeBackgroundDrainQueue } from "./background-drain/runner";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  emailJobFailureRpcArgs,
  emailJobLeaseExpiresAt,
  emailJobLeaseSeconds,
  prioritizeAndInterleaveJobsByUser,
} from "./job-queue";
import type { ClassifiedJobError } from "./job-queue";
import { createSupabaseAdmin } from "./supabase-admin";
import { getAiCapabilities } from "./ai-capabilities";

export type EmailWorkJobKind = "proposal_extraction" | "suggestion_reassessment";
export type SupabaseLike = Pick<SupabaseClient, "from"> & { rpc?: SupabaseClient["rpc"] };

export type EmailWorkJobRow = {
  id: string; user_id: string; message_id: string; kind: EmailWorkJobKind;
  status: "pending" | "running" | "succeeded" | "failed" | "dead_lettered";
  reason: string; extraction_version: number; attempts: number;
  last_error?: string | null; run_after?: string | null; locked_at?: string | null;
  lease_expires_at?: string | null; max_attempts?: number; dead_lettered_at?: string | null;
  last_error_code?: string | null; last_error_at?: string | null; completed_at?: string | null;
  created_at?: string; updated_at?: string;
};

export async function enqueueEmailWorkJob(
  input: { userId: string; messageId: string; kind: EmailWorkJobKind; dedupeKey: string; extractionVersion: number },
  db: SupabaseLike = createSupabaseAdmin(),
) {
  if (!await canAutomateEmail(input.userId, input.messageId, db)) return { enqueued: false, duplicate: false, skipped: true };
  // A permitted account still queues work while the runtime is missing; the job defers until it returns.
  if (!(await getAiCapabilities(input.userId, db)).permitted) return { enqueued: false, duplicate: false, skipped: true };
  const { error } = await db.from("email_work_extraction_jobs").insert({
    user_id: input.userId, message_id: input.messageId, kind: input.kind, status: "pending",
    reason: input.dedupeKey, extraction_version: input.extractionVersion,
    run_after: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  if (error && /duplicate key/i.test(error.message)) return { enqueued: false, duplicate: true };
  if (error) throw new Error(error.message);
  wakeBackgroundDrainQueue("email-triage");
  return { enqueued: true, duplicate: false };
}

export async function claimEmailWorkJobs(
  limit: number,
  db: SupabaseLike = createSupabaseAdmin(),
  options: { kind?: EmailWorkJobKind; messageId?: string; userId?: string } = {},
): Promise<EmailWorkJobRow[]> {
  const normalizedLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 20) : 5;
  if (options.kind === "suggestion_reassessment" && options.userId) {
    if (typeof db.rpc !== "function") throw new Error("Suggestion reassessment requires atomic queue claims.");
    const { data, error } = await db.rpc("om_claim_work_suggestion_jobs", {
      p_user_id: options.userId, p_limit: normalizedLimit, p_lease_seconds: emailJobLeaseSeconds,
    });
    if (error) throw new Error(error.message);
    return prioritizeAndInterleaveJobsByUser((data ?? []) as EmailWorkJobRow[]);
  }
  if (typeof db.rpc === "function") {
    const { data, error } = await db.rpc("om_claim_email_work_jobs", {
      p_limit: normalizedLimit, p_message_id: options.messageId ?? null, p_kind: options.kind ?? null,
      p_lease_seconds: emailJobLeaseSeconds,
    });
    if (error) throw new Error(error.message);
    return prioritizeAndInterleaveJobsByUser((data ?? []) as EmailWorkJobRow[]);
  }
  let query = db.from("email_work_extraction_jobs").select("*").eq("status", "pending").lte("run_after", new Date().toISOString());
  if (options.kind) query = query.eq("kind", options.kind);
  if (options.messageId) query = query.eq("message_id", options.messageId);
  const { data, error } = await query.order("created_at", { ascending: true }).limit(normalizedLimit);
  if (error) throw new Error(error.message);
  const jobs = (data ?? []) as EmailWorkJobRow[];
  for (const job of jobs) await update(db, job.id, { status: "running", attempts: (job.attempts ?? 0) + 1, locked_at: new Date().toISOString(), lease_expires_at: emailJobLeaseExpiresAt(), last_error: null, updated_at: new Date().toISOString() });
  return prioritizeAndInterleaveJobsByUser(jobs.map((job) => ({ ...job, status: "running", attempts: (job.attempts ?? 0) + 1 })));
}

export async function completeEmailWorkJob(jobId: string, db: SupabaseLike) {
  if (typeof db.rpc === "function") {
    const { error } = await db.rpc("om_complete_email_work_extraction_job", { p_job_id: jobId });
    if (error) throw new Error(error.message);
    return;
  }
  await update(db, jobId, { status: "succeeded", completed_at: new Date().toISOString(), lease_expires_at: null, updated_at: new Date().toISOString() }, false);
}

export async function failEmailWorkJob(jobId: string, classified: ClassifiedJobError, db: SupabaseLike) {
  const message = classified.message;
  if (classified.kind === "terminal") {
    await update(db, jobId, { status: "dead_lettered", last_error: message, last_error_code: "analysis_limit", dead_lettered_at: new Date().toISOString(), lease_expires_at: null }, false);
    return;
  }
  if (classified.kind === "llm-blocked" && typeof db.rpc === "function") {
    const { error } = await db.rpc("om_defer_llm_job", { p_table: "email_work_extraction_jobs", p_job_id: jobId, p_reason: message });
    if (error) throw new Error(error.message);
    return;
  }
  if (typeof db.rpc === "function") {
    const { error } = await db.rpc("om_fail_email_work_extraction_job", emailJobFailureRpcArgs(jobId, message));
    if (error) throw new Error(error.message);
    return;
  }
  await update(db, jobId, { status: "failed", last_error: message, last_error_at: new Date().toISOString(), lease_expires_at: null, updated_at: new Date().toISOString() }, false);
}

async function update(db: SupabaseLike, jobId: string, values: Record<string, unknown>, pendingOnly = true) {
  let query = db.from("email_work_extraction_jobs").update(values).eq("id", jobId);
  if (pendingOnly) query = query.eq("status", "pending");
  const { error } = await query;
  if (error) throw new Error(error.message);
}