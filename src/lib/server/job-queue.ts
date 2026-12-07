/**
 * Deep job-queue module: owns the claim → process → complete/fail loop,
 * error classification, concurrency, and result collection shared by the
 * Postgres-backed email job queues.
 *
 * Per-domain queues register an adapter. The adapter owns the parts that are
 * genuinely domain-specific: how jobs are claimed (each queue has its own
 * claim RPC / fallback semantics), how completion and failure are persisted
 * (including backoff, which lives in DB RPCs for some queues), and the job
 * handler itself. Behavior of existing queues is preserved exactly; this
 * module only absorbs the copy-pasted loop mechanics.
 */

export type ClassifiedJobError = {
  kind: "llm-blocked" | "terminal" | "retryable";
  message: string;
  /** The original thrown value, for adapters that key off error identity. */
  cause?: unknown;
};

export type JobQueueBatchSize = {
  min?: number;
  max?: number;
  default?: number;
};

export type JobQueueConcurrency = {
  default?: number;
  max?: number;
};

export type JobLaneAdapter<TJob extends { id: string }> = {
  /** Queue name, used for log/diagnostic context. */
  name: string;
  /**
   * Domain handler. May return metadata that is merged into the job result
   * (e.g. `{ packetId }`).
   */
  process: (job: TJob) => Promise<void | Record<string, unknown>>;
  /** Persist successful completion. */
  complete: (job: TJob) => Promise<void>;
  /**
   * Persist failure according to the classified error. The adapter decides
   * scheduling/backoff; the module only classifies.
   */
  fail: (job: TJob, error: ClassifiedJobError) => Promise<void>;
  /**
   * Optional domain-specific classification override. Return null to fall
   * back to the module defaults (LLM_BLOCKED → llm-blocked,
   * LLM_UNCERTAIN → terminal, otherwise retryable).
   */
  classifyError?: (
    message: string,
    error: unknown,
  ) => Omit<ClassifiedJobError, "cause"> | null;
  /** Runs after complete() succeeds, before the result is recorded. */
  afterComplete?: (job: TJob, meta: Record<string, unknown>) => Promise<void>;
  /** Optional failure observer (e.g. domain logging). When omitted, the module logs the failure itself, tagged with the queue name. */
  onJobError?: (job: TJob, message: string) => void;
  /**
   * Optional per-job gate run before processing (e.g. claiming a row selected
   * but not yet flipped). Return false to skip the job silently — no result
   * is recorded, matching loops that `continue` on a lost claim race.
   * Throws propagate (stop the drain).
   */
  prepare?: (job: TJob) => Promise<boolean>;
};

export type JobQueueAdapter<TJob extends { id: string }> =
  JobLaneAdapter<TJob> & {
    /** Settle stale claims before admission. Recovery must fail closed and must
     * not replay uncertain external/model operations. Adapters own claim-token
     * fencing in complete/fail; RPC-backed queues may recover inside claim. */
    recover?: () => Promise<void>;
    /** Claim a batch of jobs. Receives the module-normalized limit. */
    claim: (limit: number) => Promise<TJob[]>;
    /** Concurrency policy. Defaults to sequential (1). */
    concurrency?: JobQueueConcurrency;
    /** Claim batch size policy. Defaults to { min: 1, max: 100, default: 5 }. */
    batchSize?: JobQueueBatchSize;
  };

export type JobQueueJobResult = {
  jobId: string;
  ok: boolean;
  error?: string;
} & Record<string, unknown>;

export function normalizeJobQueueLimit(
  limit: number | undefined,
  batchSize: JobQueueBatchSize = {},
): number {
  const { min = 1, max = 100, default: fallback = 5 } = batchSize;
  return Number.isFinite(limit)
    ? Math.min(Math.max(Math.floor(limit as number), min), max)
    : fallback;
}

export function normalizeJobQueueConcurrency(
  concurrency: number | undefined,
  policy: JobQueueConcurrency = {},
): number {
  const { default: fallback = 1, max = 10 } = policy;
  return Number.isFinite(concurrency)
    ? Math.min(Math.max(Math.floor(concurrency as number), 1), max)
    : Math.min(Math.max(fallback, 1), max);
}

/** Module-default error classification shared by all LLM-backed queues. */
export function classifyJobErrorMessage(message: string): ClassifiedJobError {
  if(message==="LLM_BLOCKED: capacity_request_too_large")return {kind:"terminal",message};
  // These failures followed an inference attempt. Refunding them through
  // om_defer_llm_job would bypass max_attempts indefinitely.
  if (/^LLM_BLOCKED:\s*(invalid_output|assessment_validation_failed|unreachable)\b/.test(message)) {
    return { kind: "retryable", message };
  }
  if (message.startsWith("LLM_BLOCKED:")) {
    return { kind: "llm-blocked", message };
  }
  if (message.startsWith("LLM_UNCERTAIN:")) {
    return { kind: "terminal", message };
  }
  return { kind: "retryable", message };
}

/**
 * Run the per-job core for one already-claimed job: process → complete →
 * afterComplete, or classify → fail. Used directly by queues whose claim
 * serves multiple lanes with different concurrency (the lane owns claiming).
 * A throwing adapter.fail propagates to the caller. Returns null when the
 * adapter's prepare gate skips the job.
 */
export async function processClaimedJob<TJob extends { id: string }>(
  adapter: JobLaneAdapter<TJob>,
  job: TJob,
): Promise<JobQueueJobResult | null> {
  if (adapter.prepare && !(await adapter.prepare(job))) return null;
  try {
    const meta = (await adapter.process(job)) ?? {};
    await adapter.complete(job);
    await adapter.afterComplete?.(job, meta);
    return { jobId: job.id, ok: true, ...meta };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (adapter.onJobError) {
      adapter.onJobError(job, message);
    } else {
      console.error(`[job-queue:${adapter.name}] job ${job.id} failed`, { message });
    }
    const classified: ClassifiedJobError = {
      ...(adapter.classifyError?.(message, error) ??
        classifyJobErrorMessage(message)),
      cause: error,
    };
    await adapter.fail(job, classified);
    return { jobId: job.id, ok: false, error: message };
  }
}

/**
 * Run one queue drain: claim a batch, process each job, persist
 * complete/fail, and collect per-job results ordered by claim order.
 *
 * Semantics preserved from the per-queue loops this replaces:
 * - a throwing process handler marks that job failed and the loop continues;
 * - a throwing adapter.fail propagates (stops the drain);
 * - results are indexed by claim order regardless of completion order.
 */
export async function processJobQueue<TJob extends { id: string }>(
  adapter: JobQueueAdapter<TJob>,
  limit?: number,
  options: { concurrency?: number } = {},
): Promise<JobQueueJobResult[]> {
  await adapter.recover?.();
  const jobs = await adapter.claim(
    normalizeJobQueueLimit(limit, adapter.batchSize),
  );
  const results: Array<JobQueueJobResult | null> = new Array(jobs.length);
  let nextIndex = 0;
  const workerCount = Math.min(
    normalizeJobQueueConcurrency(options.concurrency, adapter.concurrency),
    jobs.length,
  );

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < jobs.length) {
        const index = nextIndex++;
        results[index] = await processClaimedJob(adapter, jobs[index]);
      }
    }),
  );

  return results.filter(
    (result): result is JobQueueJobResult => result !== null,
  );
}

// ---------------------------------------------------------------------------
// Shared helpers absorbed from the former email-triage-jobs.ts and
// email-job-leases.ts modules (deleted once all importers pointed here).
// ---------------------------------------------------------------------------

export function normalizeJobLimit(limit: number) {
  return Number.isFinite(limit)
    ? Math.min(Math.max(Math.floor(limit), 1), 100)
    : 5;
}

export async function runWithConcurrency<TInput, TResult>(
  inputs: TInput[],
  concurrency: number,
  handler: (input: TInput) => Promise<TResult>,
): Promise<Array<TResult | Error>> {
  const limit = Math.max(1, Math.min(concurrency, 10));
  const results: Array<TResult | Error> = new Array(inputs.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(limit, inputs.length) },
    async () => {
      while (true) {
        const current = nextIndex;
        nextIndex += 1;
        if (current >= inputs.length) return;
        try {
          results[current] = await handler(inputs[current]);
        } catch (error) {
          results[current] =
            error instanceof Error ? error : new Error(String(error));
        }
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export const emailJobLeaseSeconds = 15 * 60;

export function emailJobLeaseExpiresAt(now = Date.now()) {
  return new Date(now + emailJobLeaseSeconds * 1000).toISOString();
}

export function emailJobFailureRpcArgs(jobId: string, message: string) {
  return {
    p_job_id: jobId,
    p_error_message: message,
    p_error_code: null,
    p_error_context: {},
  };
}

/**
 * Orders claimed jobs so live inbound/user requests run before bulk retriage/backfill
 * work and concurrent users are interleaved round-robin rather than starved FIFO.
 */
export function prioritizeAndInterleaveJobsByUser<
  T extends { user_id?: string | null; reason?: string | null },
>(jobs: T[]): T[] {
  if (jobs.length <= 1) return jobs;
  const isLiveJob = (job: T) =>
    !job.reason || job.reason === "inbound" || job.reason === "user" || job.reason === "user_not_spam";
  const interleaveByUser = (items: T[]): T[] => {
    if (items.length <= 1) return items;
    const queues = new Map<string, T[]>();
    for (const item of items) {
      const key = item.user_id ?? "";
      let list = queues.get(key);
      if (!list) {
        list = [];
        queues.set(key, list);
      }
      list.push(item);
    }
    const result: T[] = [];
    const iterators = Array.from(queues.values());
    let index = 0;
    while (result.length < items.length) {
      for (const list of iterators) {
        if (index < list.length) result.push(list[index]);
      }
      index += 1;
    }
    return result;
  };
  return [
    ...interleaveByUser(jobs.filter(isLiveJob)),
    ...interleaveByUser(jobs.filter((job) => !isLiveJob(job))),
  ];
}
