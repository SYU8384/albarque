import { processEmailTriageJobs } from "./email-triage";
import { createSupabaseAdmin } from "./supabase-admin";
import {
  getEnabledEmailTriageWorkerProfiles,
  type EmailTriageWorkerProfile
} from "./email-triage-runtime-settings";

type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;

type ProcessOptions = {
  messageId?: string;
  db?: SupabaseLike;
};

export type EmailTriageWorkerRun = {
  worker: Pick<EmailTriageWorkerProfile, "id" | "displayName" | "model" | "batchSize" | "concurrency">;
  results: Array<{ jobId: string; ok: boolean; error?: string }>;
};

/**
 * Runs every enabled worker pool concurrently. Jobs are already assigned in the
 * database and each worker claims only its own rows, preserving exactly-once
 * queue ownership even when providers run at the same time.
 */
export async function processConfiguredEmailTriageWorkers(options: ProcessOptions = {}): Promise<EmailTriageWorkerRun[]> {
  const db = options.db ?? createSupabaseAdmin();
  const workers = await getEnabledEmailTriageWorkerProfiles(db);
  return await Promise.all(workers.map(async (worker) => ({
    worker: {
      id: worker.id,
      displayName: worker.displayName,
      model: worker.model,
      batchSize: worker.batchSize,
      concurrency: worker.concurrency
    },
    results: await processEmailTriageJobs(worker.batchSize, db, {
      messageId: options.messageId,
      workerProfileId: worker.id,
      concurrency: worker.concurrency,
      runtimeModel: worker.modelId ?? worker.model,
      preserveModelAssignment: Boolean(worker.modelId)
    })
  })));
}