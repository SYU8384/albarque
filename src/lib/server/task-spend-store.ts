import { createHash } from "node:crypto";
import { sanitizeOpaqueTaskId, type TaskKind } from "@/lib/task-spend";
import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseAdminLike = ReturnType<typeof createSupabaseAdmin>;

export type RecordTaskSpendStepInput = {
  userId?: string | null;
  taskKind: TaskKind;
  taskId: string;
  workflow: string;
  backend: "native" | "opencode" | "direct" | "probe";
  status: "running" | "succeeded" | "failed" | "interrupted" | "canceled" | "partial";
  startedAt?: string;
  finishedAt?: string | null;
  wallDurationMs?: number | null;
  llmDurationMs?: number;
  callCount?: number;
  pricedCalls?: number;
  unknownCalls?: number;
  waitingCalls?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWrite30mTokens?: number;
  cacheWrite12hTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  nanoUsd?: number;
  pricingVersion?: number | null;
  usageLedgerIds?: string[];
  linkedWorkspaceTaskId?: string | null;
  linkedEmailMessageId?: string | null;
};

export function hashTaskIdentity(taskKind: TaskKind, taskId: string): string {
  return createHash("sha256").update(`${taskKind}:${taskId}`).digest("hex");
}

function nonNegativeInt(value: number | undefined | null): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/**
 * Best-effort rollup persistence into `admin_task_spend_runs`.
 * Never throws: host `model-usage.sqlite` already owns durable spend admission,
 * so rollup storage failures must never block or replay paid inference.
 */
export async function recordTaskSpendStep(
  input: RecordTaskSpendStepInput,
  db: SupabaseAdminLike = createSupabaseAdmin()
): Promise<void> {
  const safeTaskId = sanitizeOpaqueTaskId(input.taskId);
  if (!safeTaskId) return;
  const taskHash = hashTaskIdentity(input.taskKind, safeTaskId);
  const ledgerIds = (input.usageLedgerIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const inputTokens = nonNegativeInt(input.inputTokens);
  const outputTokens = nonNegativeInt(input.outputTokens);
  const totalTokens = nonNegativeInt(input.totalTokens ?? inputTokens + outputTokens);

  try {
    const { error } = await db.rpc("om_record_task_spend_step", {
      p_user_id: input.userId ?? null,
      p_task_kind: input.taskKind,
      p_task_id: safeTaskId,
      p_task_hash: taskHash,
      p_workflow: input.workflow || input.taskKind,
      p_backend: input.backend,
      p_status: input.status,
      p_started_at: input.startedAt ?? new Date().toISOString(),
      p_finished_at: input.finishedAt ?? null,
      p_wall_duration_ms:
        typeof input.wallDurationMs === "number" && Number.isFinite(input.wallDurationMs) && input.wallDurationMs >= 0
          ? Math.trunc(input.wallDurationMs)
          : null,
      p_llm_duration_ms: nonNegativeInt(input.llmDurationMs),
      p_call_count: nonNegativeInt(input.callCount),
      p_priced_calls: nonNegativeInt(input.pricedCalls),
      p_unknown_calls: nonNegativeInt(input.unknownCalls),
      p_waiting_calls: nonNegativeInt(input.waitingCalls),
      p_input_tokens: inputTokens,
      p_output_tokens: outputTokens,
      p_cached_input_tokens: nonNegativeInt(input.cachedInputTokens),
      p_cache_write_30m_tokens: nonNegativeInt(input.cacheWrite30mTokens),
      p_cache_write_12h_tokens: nonNegativeInt(input.cacheWrite12hTokens),
      p_reasoning_tokens: nonNegativeInt(input.reasoningTokens),
      p_total_tokens: totalTokens,
      p_nano_usd: nonNegativeInt(input.nanoUsd),
      p_pricing_version: input.pricingVersion ?? null,
      p_usage_ledger_ids: ledgerIds,
      p_linked_workspace_task_id: input.linkedWorkspaceTaskId ?? null,
      p_linked_email_message_id: input.linkedEmailMessageId ?? null
    });
    if (error) {
      console.warn("[task-spend] rollup unavailable:", error.message);
    }
  } catch (error) {
    console.warn("[task-spend] rollup threw:", error instanceof Error ? error.message : String(error));
  }
}
