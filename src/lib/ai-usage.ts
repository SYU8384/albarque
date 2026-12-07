/** The shape of Settings > AI usage, shared by the route and the page (server/ai-usage.ts). */
export type UsageTotals = { calls: number; failedCalls: number; inputTokens: number; outputTokens: number; costUsd: number; unpricedCalls: number };
export type UsageModel = UsageTotals & { model: string; provider: string };
export type UsageDay = { date: string; tokens: number; costUsd: number; calls: number };
export type UsageTask = UsageTotals & { id: string; kind: string; workflow: string; startedAt: string; endedAt: string; models: string[] };
export type UsageSummary = { days: number; since: string; totals: UsageTotals; models: UsageModel[]; daily: UsageDay[]; tasks: UsageTask[]; truncated: boolean };
