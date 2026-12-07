import type { AgentRuntimeUsage } from "@/lib/types";
import type { ModelUsage } from "./model-call/types";

export const inputTokensOf = (usage: ModelUsage) => usage.freshInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

/** The usage a runtime reports with its reply (runtimeMetadata.usage), from the typed counts. */
export function runtimeUsage(usage: ModelUsage | undefined): AgentRuntimeUsage | undefined {
  if (!usage) return undefined;
  const input = inputTokensOf(usage);
  return {
    inputTokens: input, outputTokens: usage.outputTokens, totalTokens: input + usage.outputTokens,
    raw: { input_tokens: input, output_tokens: usage.outputTokens, total_tokens: input + usage.outputTokens,
      cache_read_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens, reasoning_tokens: usage.reasoningTokens },
  };
}
