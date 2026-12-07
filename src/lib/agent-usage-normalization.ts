import type { AgentRuntimeUsage } from "./types";

const safeUsageKeys = new Set([
  "cost_cached_tokens", "cost_cache_write_tokens", "cost_write_30m_tokens", "cost_write_12h_tokens", "cost_reasoning_tokens", "cost_nano_usd", "cost_priced_calls", "cost_unpriced_calls", "cost_cache_unknown_calls", "cost_pricing_version",
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "input_tokens",
  "output_tokens",
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cached_tokens",
  "reasoning_tokens",
  "audio_tokens",
  "accepted_prediction_tokens",
  "rejected_prediction_tokens"
]);

const safeUsageObjectKeys = new Set([
  "prompt_tokens_details",
  "completion_tokens_details",
  "input_tokens_details",
  "output_tokens_details"
]);

export function normalizeRuntimeUsage(value: unknown): AgentRuntimeUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;

  const usage = value as Record<string, unknown>;
  const inputTokens =
    nonNegativeInteger(usage.prompt_tokens) ??
    nonNegativeInteger(usage.input_tokens) ??
    nonNegativeInteger(usage.inputTokens);
  const outputTokens =
    nonNegativeInteger(usage.completion_tokens) ??
    nonNegativeInteger(usage.output_tokens) ??
    nonNegativeInteger(usage.outputTokens);
  const totalTokens =
    nonNegativeInteger(usage.total_tokens) ??
    nonNegativeInteger(usage.totalTokens) ??
    (inputTokens !== undefined || outputTokens !== undefined ? (inputTokens ?? 0) + (outputTokens ?? 0) : undefined);
  const raw = sanitizeUsagePayload(usage);

  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined && Object.keys(raw).length === 0) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    raw
  };
}

function sanitizeUsagePayload(usage: Record<string, unknown>) {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(usage)) {
    if (safeUsageKeys.has(key)) {
      const numeric = nonNegativeInteger(value);
      if (numeric !== undefined) sanitized[key] = numeric;
      continue;
    }
    if (safeUsageObjectKeys.has(key) && value && typeof value === "object" && !Array.isArray(value)) {
      const nested: Record<string, unknown> = {};
      for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (nestedKey === "cache_write_tokens_details" && nestedValue && typeof nestedValue === "object" && !Array.isArray(nestedValue)) {
          const split: Record<string, number> = {};
          for (const key of ["ttl_30m_tokens", "ttl_12h_tokens"]) {
            const value = nonNegativeInteger((nestedValue as Record<string, unknown>)[key]);
            if (value !== undefined) split[key] = value;
          }
          nested[nestedKey] = split;
          continue;
        }
        const numeric = nonNegativeInteger(nestedValue);
        if (numeric !== undefined) nested[nestedKey] = numeric;
      }
      if (Object.keys(nested).length > 0) sanitized[key] = nested;
    }
  }
  return sanitized;
}

function nonNegativeInteger(value: unknown) {
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return undefined;
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : undefined;
}
