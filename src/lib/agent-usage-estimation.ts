import type { AgentRuntimeUsageEstimate } from "./types";

const charactersPerEstimatedToken = 4;

export function estimateRuntimeUsage(inputText: string, outputText: string): AgentRuntimeUsageEstimate | undefined {
  const inputTokens = estimateTextTokens(inputText);
  const outputTokens = estimateTextTokens(outputText);
  const totalTokens = inputTokens + outputTokens;
  if (totalTokens <= 0) return undefined;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    method: "char_ratio_v1",
    confidence: "low"
  };
}

function estimateTextTokens(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return 0;
  return Math.ceil(normalized.length / charactersPerEstimatedToken);
}
