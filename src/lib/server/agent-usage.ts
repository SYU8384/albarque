import type { AgentMode, AgentResponsePayload } from "@/lib/types";
export { normalizeRuntimeUsage } from "@/lib/agent-usage-normalization";
import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;

type AgentUsageSource =
  | "chat"
  | "email_triage"
  | "email_draft"
  | "email_summary"
  | "email_work"
  | "outreach";

export type AgentUsageContextIds = {
  fingerprint?: string;
  contextKey?: string;
  clientTurnId?: string;
  activeSessionId?: string;
  messageId?: string;
  draftId?: string;
  jobId?: string;
  runId?: string;
  candidateId?: string;
};

export type RecordAgentUsageInput = {
  userId: string;
  mode: AgentMode;
  source: AgentUsageSource;
  contextIds?: AgentUsageContextIds;
  response?: AgentResponsePayload;
  success?: boolean;
  errorClass?: string;
  runtimeId?: string;
  runtimeModel?: string | null;
};

export async function recordAgentUsageEvent(
  input: RecordAgentUsageInput,
  db: SupabaseLike = createSupabaseAdmin()
) {
  if (input.response?.runtimeMetadata?.reused) return;
  const usage = input.response?.runtimeMetadata?.usage;
  const usageEstimate = usage ? undefined : input.response?.runtimeMetadata?.usageEstimate;
  const success = input.success ?? !input.response?.error;
  const errorClass = input.errorClass ?? (input.response?.error ? "runtime_error" : null);

  try {
    const { error } = await db.from("agent_usage_events").insert({
      user_id: input.userId,
      runtime_id: input.runtimeId ?? (process.env.ALBARQUE_AGENT_RUNTIME==="native"?"native":"openclaw"),
      runtime_model: input.response?.runtimeMetadata?.model ?? input.runtimeModel ?? null,
      mode: input.mode,
      source: input.source,
      context_ids: sanitizeContextIds(input.contextIds ?? {}),
      success,
      error_class: errorClass,
      usage_available: Boolean(usage),
      input_tokens: usage?.inputTokens ?? null,
      output_tokens: usage?.outputTokens ?? null,
      total_tokens: usage?.totalTokens ?? null,
      estimated_input_tokens: usageEstimate?.inputTokens ?? null,
      estimated_output_tokens: usageEstimate?.outputTokens ?? null,
      estimated_total_tokens: usageEstimate?.totalTokens ?? null,
      usage_estimate_method: usageEstimate?.method ?? null,
      usage_estimate_confidence: usageEstimate?.confidence ?? null,
      runtime_request_id: sanitizeRuntimeIdentifier(input.response?.runtimeMetadata?.requestId),
      runtime_response_id: sanitizeRuntimeIdentifier(input.response?.runtimeMetadata?.responseId),
      raw_usage: usage?.raw ?? {}
    });

    if (error) {
      console.error("[agent-usage] could not record usage event:", error.message);
    }
  } catch (error) {
    console.error("[agent-usage] usage event insert threw:", error instanceof Error ? error.message : String(error));
  }
}

function sanitizeContextIds(contextIds: AgentUsageContextIds) {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(contextIds)) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    sanitized[key] = trimmed.slice(0, 160);
  }
  return sanitized;
}

function sanitizeRuntimeIdentifier(value: string | undefined) {
  const trimmed = value?.trim().slice(0, 160);
  if (!trimmed) return null;
  if (/(api[_-]?key|secret|password|passwd|private[_-]?key|service[_-]?role|access[_-]?token|refresh[_-]?token|authorization:\s*bearer)/i.test(trimmed)) {
    return null;
  }
  return /^[A-Za-z0-9._:-]+$/.test(trimmed) ? trimmed : null;
}
