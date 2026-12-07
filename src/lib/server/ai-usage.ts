import { LOCAL_USER_ID } from "@/lib/local-user";
import { createSupabaseAdmin } from "./supabase-admin";
import { callCostUsd, modelPrice } from "./ai-pricing";
import { LOCAL_AI_RUNTIME_REF, localAiTarget } from "./local-ai";

/**
 * The AI usage page: tokens and an estimated cost for each task the assistant
 * ran, from the activity row written for every model call (llm-routing.ts).
 * Costs use list prices from the bundled catalog; a call to a model with no
 * known price counts as unpriced rather than free.
 */

export const USAGE_PERIODS = [7, 30, 90] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
const MAX_ROWS = 20_000;
const MAX_TASKS = 200;

export type UsageActivityRow = {
  created_at: string;
  workflow: string;
  outcome: string;
  input_tokens: number | null;
  output_tokens: number | null;
  model_id: string | null;
  connection_id: string | null;
  context_ids: Record<string, unknown> | null;
  usage_details: Record<string, unknown> | null;
};
export type UsageModelRow = { id: string; model_key: string; name: string; connection_id: string };
export type UsageConnectionRow = { id: string; provider: string; name: string; runtime_ref?: string | null };

import type { UsageDay, UsageModel, UsageSummary, UsageTask, UsageTotals } from "@/lib/ai-usage";
export type { UsageDay, UsageModel, UsageSummary, UsageTask, UsageTotals };

const zero = (): UsageTotals => ({ calls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0 });
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);

/** Cached prompt tokens, wherever the provider reports them. */
export function cachedInputTokens(details: Record<string, unknown> | null | undefined) {
  if (!details) return 0;
  const nested = (key: string) => {
    const value = details[key];
    return value && typeof value === "object" ? count((value as Record<string, unknown>).cached_tokens) : 0;
  };
  return count(details.cost_cached_tokens) || count(details.cached_tokens) || count(details.cache_read_input_tokens) || nested("prompt_tokens_details") || nested("input_tokens_details");
}

function add(target: UsageTotals, call: { failed: boolean; input: number; output: number; cost: number | null }) {
  target.calls += 1;
  if (call.failed) target.failedCalls += 1;
  target.inputTokens += call.input;
  target.outputTokens += call.output;
  if (call.cost === null) target.unpricedCalls += 1;
  else target.costUsd += call.cost;
}

/** Pure: turns the stored rows into the page's summary. Rows are newest first. */
export function summarizeUsage(input: {
  rows: UsageActivityRow[];
  models: UsageModelRow[];
  connections: UsageConnectionRow[];
  days: number;
  since: Date;
  truncated?: boolean;
  /** The provider saved in Settings, whose address says whether its model runs on this computer. */
  local?: { baseUrl: string; model: string } | null;
}): UsageSummary {
  const models = new Map(input.models.map((model) => [model.id, model]));
  const connections = new Map(input.connections.map((connection) => [connection.id, connection]));
  const totals = zero();
  const byModel = new Map<string, UsageModel>();
  const byDay = new Map<string, UsageDay>();
  const byTask = new Map<string, UsageTask>();

  for (const row of input.rows) {
    const model = row.model_id ? models.get(row.model_id) : undefined;
    const connection = connections.get(row.connection_id ?? model?.connection_id ?? "");
    const inputTokens = count(row.input_tokens);
    const outputTokens = count(row.output_tokens);
    // A call stopped before it reached the model used nothing.
    const reached = inputTokens + outputTokens > 0;
    // Only for the model in use now: earlier ones may have been served elsewhere.
    const current = connection?.runtime_ref === LOCAL_AI_RUNTIME_REF && input.local?.model === model?.model_key;
    const price = model ? modelPrice(connection?.provider, model.model_key, current ? input.local?.baseUrl : undefined) : null;
    const cost = !reached ? 0 : price ? callCostUsd(price, { inputTokens, outputTokens, cachedInputTokens: cachedInputTokens(row.usage_details), cacheWriteInputTokens: count(row.usage_details?.cost_cache_write_tokens) }) : null;
    const call = { failed: row.outcome !== "success", input: inputTokens, output: outputTokens, cost };
    add(totals, call);

    const modelName = model?.name || model?.model_key || "Unknown model";
    const modelKey = `${connection?.name ?? ""}\u0000${modelName}`;
    const modelEntry = byModel.get(modelKey) ?? { ...zero(), model: modelName, provider: connection?.name ?? "" };
    add(modelEntry, call);
    byModel.set(modelKey, modelEntry);

    const date = row.created_at.slice(0, 10);
    const day = byDay.get(date) ?? { date, tokens: 0, costUsd: 0, calls: 0 };
    day.tokens += inputTokens + outputTokens;
    day.costUsd += cost ?? 0;
    day.calls += 1;
    byDay.set(date, day);

    const context = row.context_ids ?? {};
    const taskKind = typeof context.taskKind === "string" ? context.taskKind : "chat_run";
    const taskId = typeof context.taskId === "string" ? context.taskId : `${row.workflow}:${row.created_at}`;
    const taskKey = `${taskKind}:${taskId}`;
    const task = byTask.get(taskKey) ?? { ...zero(), id: taskKey, kind: taskKind, workflow: row.workflow, startedAt: row.created_at, endedAt: row.created_at, models: [] };
    add(task, call);
    if (row.created_at < task.startedAt) task.startedAt = row.created_at;
    if (row.created_at > task.endedAt) task.endedAt = row.created_at;
    if (!task.models.includes(modelName)) task.models.push(modelName);
    byTask.set(taskKey, task);
  }

  return {
    days: input.days,
    since: input.since.toISOString(),
    totals,
    models: [...byModel.values()].sort((a, b) => b.costUsd - a.costUsd || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)),
    daily: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    tasks: [...byTask.values()].sort((a, b) => b.endedAt.localeCompare(a.endedAt)).slice(0, MAX_TASKS),
    truncated: Boolean(input.truncated),
  };
}

export function parseUsagePeriod(value: string | null | undefined): UsagePeriod {
  const days = Number(value);
  return (USAGE_PERIODS as readonly number[]).includes(days) ? (days as UsagePeriod) : 30;
}

type Db = ReturnType<typeof createSupabaseAdmin>;

/** Loads the owner's usage for the last `days` days. Background calls without a user count too. */
export async function getAiUsage(userId: string, days: UsagePeriod, db: Db = createSupabaseAdmin(), now = new Date()): Promise<UsageSummary> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const owner = userId === LOCAL_USER_ID ? `user_id.eq.${userId},user_id.is.null` : `user_id.eq.${userId}`;
  const { data: rows, error } = await db
    .from("llm_request_activity")
    .select("created_at,workflow,outcome,input_tokens,output_tokens,model_id,connection_id,context_ids,usage_details")
    .or(owner)
    .gte("created_at", since.toISOString())
    .order("created_at", { ascending: false })
    .limit(MAX_ROWS);
  if (error) throw new Error(`Could not read AI usage: ${error.message}`);
  const activity = (rows ?? []) as UsageActivityRow[];
  const modelIds = [...new Set(activity.map((row) => row.model_id).filter((id): id is string => Boolean(id)))];
  const { data: models, error: modelError } = modelIds.length
    ? await db.from("llm_models").select("id,model_key,name,connection_id").in("id", modelIds)
    : { data: [], error: null };
  if (modelError) throw new Error(`Could not read AI models: ${modelError.message}`);
  const connectionIds = [...new Set([
    ...activity.map((row) => row.connection_id),
    ...((models ?? []) as UsageModelRow[]).map((model) => model.connection_id),
  ].filter((id): id is string => Boolean(id)))];
  const { data: connections, error: connectionError } = connectionIds.length
    ? await db.from("llm_connections").select("id,provider,name,runtime_ref").in("id", connectionIds)
    : { data: [], error: null };
  if (connectionError) throw new Error(`Could not read AI connections: ${connectionError.message}`);
  // Without a saved provider (or outside the desktop app) there is no address to read.
  const target = await localAiTarget(db).catch(() => null);
  return summarizeUsage({
    local: target ? { baseUrl: target.connection.baseUrl, model: target.model } : null,
    rows: activity,
    models: (models ?? []) as UsageModelRow[],
    connections: (connections ?? []) as UsageConnectionRow[],
    days,
    since,
    truncated: activity.length >= MAX_ROWS,
  });
}
