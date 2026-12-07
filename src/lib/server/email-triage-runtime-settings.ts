import { createSupabaseAdmin } from "./supabase-admin";
import { effectiveLlmHealth, type LlmConnection, type LlmModel } from "@/lib/llm-admin";
type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;
export type EmailTriageWorkerProfile = {
  id: string;
  displayName: string;
  provider: string;
  model: string;
  rateLimitScope: string;
  modelId?: string;
  enabled: boolean;
  batchSize: number;
  concurrency: number;
  trafficShare: number;
  maxConcurrency: number;
  updatedAt?: string;
  updatedBy?: string | null;
};
export type EmailTriageRuntimeSettings = { workers: EmailTriageWorkerProfile[] };
type WorkerRow = {
  id: string;
  display_name: string;
  provider: string;
  model: string;
  rate_limit_scope: string;
  llm_model_id: string | null;
  enabled: boolean;
  batch_size: number;
  concurrency: number;
  traffic_share: number;
  updated_at?: string;
  updated_by?: string | null;
};
export async function getEmailTriageRuntimeSettings(
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<EmailTriageRuntimeSettings> {
  const [{ data: rows, error }, { data: models, error: me }, { data: connections, error: ce }] =
    await Promise.all([
      db.from("email_triage_worker_profiles").select("*").order("id"),
      db.from("llm_models").select("*"),
      db.from("llm_connections").select("*"),
    ]);
  if (error || me || ce) throw new Error("Worker registry is unavailable.");
  return {
    workers: ((rows ?? []) as WorkerRow[]).map((row) => {
      const model = (models as LlmModel[]).find((m) => m.id === row.llm_model_id);
      const connection = (connections as LlmConnection[]).find(
        (c) => c.id === model?.connection_id,
      );
      return {
        id: row.id,
        displayName: row.display_name,
        provider: connection?.provider ?? row.provider,
        model: model && connection ? `${connection.provider}/${model.model_key}` : row.model,
        rateLimitScope: connection?.account_scope ?? row.rate_limit_scope,
        modelId: model?.id,
        enabled: row.enabled,
        batchSize: row.batch_size,
        concurrency: row.concurrency,
        trafficShare: row.traffic_share,
        maxConcurrency: connection?.max_concurrency ?? row.concurrency,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
      };
    }),
  };
}
export async function getEnabledEmailTriageWorkerProfiles(
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const [{ workers }, { data: models }, { data: connections }] = await Promise.all([
    getEmailTriageRuntimeSettings(db),
    db.from("llm_models").select("*"),
    db.from("llm_connections").select("*"),
  ]);
  return workers.filter((w) => {
    const m = (models as LlmModel[] | null)?.find((m) => m.id === w.modelId);
    const c = (connections as LlmConnection[] | null)?.find((c) => c.id === m?.connection_id);
    return (
      w.enabled &&
      m?.enabled &&
      m.verified_at &&
      c &&
      m.verified_version === c.applied_version &&
      ["working", "degraded"].includes(effectiveLlmHealth(c))
    );
  });
}
export function validateEmailTriageRuntimeSettings(
  input: EmailTriageRuntimeSettings,
): EmailTriageRuntimeSettings {
  if (!Array.isArray(input.workers) || input.workers.length > 100)
    throw new Error("Invalid worker registry.");
  const ids = new Set<string>();
  for (const w of input.workers) {
    if (typeof w.id !== "string" || ids.has(w.id)) throw new Error("Duplicate or invalid worker.");
    ids.add(w.id);
    if (!Number.isInteger(w.batchSize) || w.batchSize < 1 || w.batchSize > 100)
      throw new Error("Batch size must be between 1 and 100.");
    if (
      !Number.isInteger(w.concurrency) ||
      w.concurrency < 1 ||
      w.concurrency > Math.min(w.batchSize, w.maxConcurrency)
    )
      throw new Error("Concurrency exceeds the batch or connection limit.");
    if (!Number.isInteger(w.trafficShare) || w.trafficShare < 0 || w.trafficShare > 100)
      throw new Error("Traffic share must be between 0 and 100.");
    // Zero-share workers can drain already-owned jobs or serve an explicit fallback.
  }
  if (input.workers.length && input.workers.reduce((n, w) => n + w.trafficShare, 0) !== 100)
    throw new Error("Worker traffic shares must total 100%.");
  return input;
}
export async function updateEmailTriageRuntimeSettings(
  actorUserId: string,
  input: EmailTriageRuntimeSettings,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const current = await getEmailTriageRuntimeSettings(db);
  if (!Array.isArray(input.workers) || input.workers.length !== current.workers.length)
    throw new Error("Refresh the worker registry before saving.");
  const next = validateEmailTriageRuntimeSettings({
    workers: input.workers.map((w) => {
      const original = current.workers.find((o) => o.id === w.id);
      if (!original) throw new Error("Unknown worker.");
      return {
        ...original,
        enabled: w.enabled,
        batchSize: w.batchSize,
        concurrency: w.concurrency,
        trafficShare: w.trafficShare,
      };
    }),
  });
  const { error } = await db.rpc("om_update_llm_workers", {
    p_actor: actorUserId,
    p_workers: next.workers.map((w) => ({
      id: w.id,
      enabled: w.enabled,
      batch_size: w.batchSize,
      concurrency: w.concurrency,
      traffic_share: w.trafficShare,
      expected_updated_at: current.workers.find((c) => c.id === w.id)?.updatedAt,
    })),
  });
  if (error)
    throw new Error(
      "Worker settings changed or a selected model is not ready. Refresh and test before saving.",
    );
  return getEmailTriageRuntimeSettings(db);
}
