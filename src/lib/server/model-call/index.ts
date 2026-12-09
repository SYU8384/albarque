import type { LlmSelection } from "@/lib/llm-routing";
import type { LlmWorkflow } from "@/lib/llm-admin";
import { UsageMeter } from "../model-usage";
import { formatTaskHeader, resolveTaskAttribution } from "@/lib/task-spend";
import { ADAPTERS, modelCanSearchWeb, type Protocol, type ResolvedConnection } from "./adapters";
import { resolveConnection } from "./connection";
import { diagnosedFailure, LlmCallFailure } from "./failure";
import { route, type RoutingOptions } from "./routing";
import { modelTransport } from "./transport";
import type { ModelEffort, ModelReply, ModelSession, ModelTurn, ModelUsage, ModelVerdict } from "./types";

export type * from "./types";
export { LlmCallFailure, failureForStatus, knownFailureCode, type LlmFailureCode, type LlmFailureDiagnostic } from "./failure";
export { LlmRoutingFailure } from "./routing";
export { isClaudeModel, modelCanSearchWeb, parseToolArguments, replayableToolCall, openAiUsage as readOpenAiUsage } from "./adapters";
export { isLoopbackAddress, configuredConnection, configuredConnections } from "./connection";
export type { Protocol as ModelProtocol } from "./adapters";

/**
 * The model call module. A caller states the workflow, the conversation and
 * how to judge the answer; the module owns the rest: choosing and leasing a
 * routed connection, resolving its address and key, speaking the provider's
 * format (chat completions, Responses or Anthropic Messages), retries on the
 * desktop, one mapping from failures to connection health, one vocabulary of
 * stop reasons, and recording the usage and spend of every request.
 *
 * Interface:
 * - `callModel(request)` sends `messages` once and passes the reply to `read`,
 *   or, for a conversation such as a tool loop, hands `converse` a session
 *   whose `send` may be called repeatedly under the same lease.
 * - The verdict's `valid: false` is a failed inference: routing records it and
 *   may try another connection when `safeToRetry`. A thrown LlmCallFailure is
 *   a provider failure; any other thrown error is treated as uncertain.
 * - It resolves to `{ value, selection, reused? }`, or rejects with an Error
 *   whose message is `LLM_BLOCKED: <code>` or `LLM_UNCERTAIN: <code>` and
 *   whose `lastValue` holds the last rejected value.
 */
export type ModelCallRequest<T> = RoutingOptions & {
  /** "foreground" for work a person is waiting for. Default "background". */
  priority?: "foreground" | "background";
  /** Default: the workflow's effort (workflowEffort). */
  effort?: ModelEffort;
  /** A lower output limit than the connection's own. Claude always gets at least 16,384 tokens. */
  maxOutputTokens?: number;
  /** Default: a timeout of `timeoutMs`. */
  signal?: AbortSignal;
} & (
  | (ModelTurn & { read(reply: ModelReply, session: ModelSession): ModelVerdict<T> | Promise<ModelVerdict<T>>; converse?: never })
  | { converse(session: ModelSession): Promise<ModelVerdict<T>>; read?: never; messages?: never }
);
export type ModelCallResult<T> = { value: T; selection: LlmSelection; reused?: boolean };

/** Bounded workflow policy; task text cannot raise the reasoning budget. */
export function workflowEffort(workflow: LlmWorkflow): ModelEffort {
  switch (workflow) {
  case "chat": case "email_research": case "manage_memory": case "propose_folder_tree": case "revise_folder_tree": case "generate_agent_skill": case "product_feedback_analysis": return "high";
  case "triage_email_event": case "process_email_event": case "generate_indexes": case "propose_email_label": case "evaluate_email_policies": case "evaluate_email_label_intent": return "low";
  default: return "medium";
  }
}

function addUsage(total: ModelUsage | undefined, next: ModelUsage): ModelUsage {
  if (!total) return { ...next };
  return {
    freshInputTokens: total.freshInputTokens + next.freshInputTokens, cacheReadTokens: total.cacheReadTokens + next.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + next.cacheWriteTokens, outputTokens: total.outputTokens + next.outputTokens,
    reasoningTokens: total.reasoningTokens + next.reasoningTokens,
    ...(total.cacheWrite12hTokens !== undefined || next.cacheWrite12hTokens !== undefined ? { cacheWrite12hTokens: (total.cacheWrite12hTokens ?? 0) + (next.cacheWrite12hTokens ?? 0) } : {}),
  };
}

type SessionOptions = {
  selection: LlmSelection; userId?: string; workflow: LlmWorkflow; headers: Record<string, string>;
  effort: ModelEffort; maxOutputTokens?: number; signal: AbortSignal; beforeInference?: () => Promise<void>;
};

function openSession(options: SessionOptions) {
  const { selection } = options;
  // Priced as each request arrives; the address, once resolved, tells whether the model runs on this computer.
  const meter = new UsageMeter({ provider: selection.connection.provider, modelKey: selection.model.model_key });
  const ledger: string[] = [];
  let total: ModelUsage | undefined, complete = true, sends = 0, recorded = false, responseId: string | undefined;
  let connection: Promise<ResolvedConnection> | undefined;
  const session: ModelSession = {
    selection,
    async send(turn) {
      // Routing checks before the first request; a conversation checks again before each later one.
      if (sends > 0) await options.beforeInference?.();
      options.signal.throwIfAborted();
      connection ??= resolveConnection(selection.connection.runtime_ref, selection.connection.applied_version, selection.model.model_key);
      const resolved = await connection;
      meter.target.baseUrl = resolved.baseUrl;
      if (turn.webSearch && !modelCanSearchWeb(resolved.protocol, selection.model.model_key)) {
        // This connection cannot serve the request at all: try another without touching its health.
        const failure = new LlmCallFailure("invalid_output", false, true);
        failure.diagnostic = { stage: "connection_resolution" };
        throw failure;
      }
      const { transport, ledger: ids } = modelTransport(globalThis.fetch, process.env.ALBARQUE_DESKTOP === "1");
      let reply: ModelReply;
      try {
        reply = await ADAPTERS[resolved.protocol as Protocol]({ connection: resolved, model: selection.model.model_key, turn, effort: options.effort,
          maxOutputTokens: options.maxOutputTokens, headers: options.headers, signal: options.signal }, transport);
      } catch (error) {
        ledger.push(...ids);
        const failure = diagnosedFailure(error, "provider_stream");
        meter.failed(failure.beforeInference);
        sends++;
        // A refusal after earlier turns ran leaves the conversation half done.
        if (sends > 1 && failure.beforeInference && ["capacity_wait", "rate_limited"].includes(failure.code)) {
          const uncertain = new LlmCallFailure("unreachable", true);
          uncertain.diagnostic = failure.diagnostic;
          throw uncertain;
        }
        throw failure;
      }
      ledger.push(...ids);
      sends++;
      session.record(reply.usage);
      if (reply.responseId) responseId = reply.responseId;
      return reply;
    },
    usage: () => complete ? total : undefined,
    record(usage) {
      recorded = true;
      meter.add(usage);
      if (usage) total = addUsage(total, usage);
      else complete = false;
    },
  };
  // Nothing reached a provider and nothing was reported: the usage is unknown, not zero.
  return { session, ledger, activity: () => sends || recorded ? meter.snapshot() : undefined, responseId: () => responseId, total: () => total };
}

export async function callModel<T>(request: ModelCallRequest<T>): Promise<ModelCallResult<T>> {
  const attribution = request.taskAttribution ?? resolveTaskAttribution(request.workflow, request.usageContext, crypto.randomUUID());
  const task = formatTaskHeader(attribution);
  const headers = { ...(request.userId ? { "x-albarque-owner": request.userId } : {}), ...(task ? { "x-albarque-task": task } : {}), "x-albarque-priority": request.priority ?? "background" };
  const signal = request.signal ?? AbortSignal.timeout(request.timeoutMs ?? 300_000);
  return route<T>({ ...request, taskAttribution: attribution }, async selection => {
    const opened = openSession({ selection, userId: request.userId, workflow: request.workflow, headers, effort: request.effort ?? workflowEffort(request.workflow),
      maxOutputTokens: request.maxOutputTokens, signal, beforeInference: request.beforeInference });
    try {
      const verdict = request.converse
        ? await request.converse(opened.session)
        : await request.read(await opened.session.send({ messages: request.messages, tools: request.tools, output: request.output, webSearch: request.webSearch }), opened.session);
      const activityUsage = opened.activity();
      return { ...verdict, activityUsage, inputTokens: activityUsage?.inputTokens, outputTokens: activityUsage?.outputTokens,
        ...(opened.ledger.length ? { usageLedgerIds: [...opened.ledger] } : {}), ...(opened.responseId() ? { responseId: opened.responseId() } : {}) };
    } catch (error) {
      const failure = diagnosedFailure(error, "runtime");
      failure.activityUsage = opened.activity() ?? failure.activityUsage;
      if (opened.ledger.length && !failure.usageLedgerIds?.length) failure.usageLedgerIds = [...opened.ledger];
      throw failure;
    }
  });
}

/**
 * Who an unrouted request is charged to. With an account the request writes
 * one activity row, priced like a routed call; it still takes no lease.
 */
export type ConnectionAccount = {
  workflow: LlmWorkflow;
  userId?: string;
  /** The saved connection and model rows, when there are any. */
  connectionId?: string;
  modelId?: string;
  /** The catalog provider, for pricing. */
  provider?: string;
  usageContext?: Record<string, unknown>;
  db?: { from(table: string): { insert(row: Record<string, unknown>): PromiseLike<{ error: unknown }> } };
};

/**
 * One request to a connection outside routing, with no lease. For checking a
 * connection before it is saved (there is no row to account against, so no
 * account), and for the desktop's web search, which runs inside a tool loop
 * that already holds the connection's lease and passes an account.
 */
export async function callConnection(connection: { baseUrl: string; apiKey: string; protocol: Protocol }, model: string, turn: ModelTurn,
  options: { signal?: AbortSignal; effort?: ModelEffort; maxOutputTokens?: number; fetcher?: typeof fetch; account?: ConnectionAccount } = {}) {
  const { transport } = modelTransport(options.fetcher ?? globalThis.fetch, process.env.ALBARQUE_DESKTOP === "1");
  const meter = new UsageMeter({ provider: options.account?.provider, modelKey: model, baseUrl: connection.baseUrl });
  const started = Date.now();
  let reply: ModelReply;
  try {
    reply = await ADAPTERS[connection.protocol]({ connection, model, turn, effort: options.effort ?? "low", maxOutputTokens: options.maxOutputTokens, headers: {},
      signal: options.signal ?? AbortSignal.timeout(45_000) }, transport);
  } catch (error) {
    const failure = diagnosedFailure(error, "provider_stream");
    meter.failed(failure.beforeInference);
    if (options.account) await recordUnrouted(options.account, meter, Date.now() - started, failure);
    throw failure;
  }
  meter.add(reply.usage);
  if (options.account) await recordUnrouted(options.account, meter, Date.now() - started);
  return reply;
}

/** The activity row of an unrouted request, in the same shape routing writes. */
async function recordUnrouted(account: ConnectionAccount, meter: UsageMeter, latencyMs: number, failure?: LlmCallFailure) {
  const usage = meter.snapshot();
  const reached = usage.cost.pricedCalls + usage.cost.unpricedCalls > 0;
  const db = account.db ?? (await import("../supabase-admin")).createSupabaseAdmin();
  const { error } = await db.from("llm_request_activity").insert({
    user_id: account.userId ?? null, workflow: account.workflow, context_ids: account.usageContext ?? {},
    connection_id: account.connectionId ?? null, model_id: account.modelId ?? null,
    latency_ms: latencyMs, outcome: failure?.code ?? "success",
    input_tokens: reached ? usage.inputTokens : null, output_tokens: reached ? usage.outputTokens : null,
    usage_details: { ...usage.raw, ...(failure?.diagnostic ? { failure: failure.diagnostic } : {}) },
    cost_nano_usd: reached ? usage.cost.nanoUsd : 0, cost_source: reached ? usage.cost.source : "none",
  });
  // The request already ran; losing its row must not lose its result.
  if (error) console.warn("[model-call] could not record an unrouted request", { workflow: account.workflow });
}
