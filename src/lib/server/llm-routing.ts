import type { TriageRejectionCode } from "../agent-policy";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {isRoutableLlm} from "../llm-canonical";
import { planLlmCandidates, type LlmSelection } from "@/lib/llm-routing";
import { requiredLlmCapabilities, type LlmWorkflow } from "@/lib/llm-admin";
import { estimateLunaCost, LUNA_COST_PRICING } from "@/lib/llm-cost";
import { resolveTaskAttribution, type TaskAttribution } from "@/lib/task-spend";
import type { AgentRuntimeUsage } from "@/lib/types";
import { getLlmSnapshot } from "./llm-admin-store";
import { createSupabaseAdmin } from "./supabase-admin";
import { automaticGuard, automaticGuardError, automaticRevision, type AutomaticInference } from "./automatic-inference";
import { hashTaskIdentity, recordTaskSpendStep } from "./task-spend-store";

export type LlmFailureCode = "capacity_request_too_large" | "capacity_wait" | "insufficient_balance" | "authentication_failed" | "rate_limited" | "unreachable" | "invalid_output" | "assessment_validation_failed";
export type LlmFailureDiagnostic = { stage: "connection_resolution" | "provider_http" | "provider_stream" | "provider_response" | "runtime"; rejectionCode?: TriageRejectionCode; httpStatus?: number; requestId?: string; causeCode?: string; errorKind?: string };
export class LlmCallFailure extends Error {
  diagnostic?: LlmFailureDiagnostic;
  activityUsage?: AgentRuntimeUsage;
  usageLedgerIds?: string[];
  constructor(public code: LlmFailureCode, public uncertain = false, public beforeInference = false) { super(code); }
}
class LlmRoutingFailure extends Error {
  constructor(message: string, public lastValue?: unknown) { super(message); }
}
type InferenceResult<T> = {
  value: T; valid: boolean; rejectionCode?: TriageRejectionCode; validationFailure?: "assessment_validation_failed";
  inputTokens?: number; outputTokens?: number; usage?: AgentRuntimeUsage; activityUsage?: AgentRuntimeUsage;
  usageLedgerIds?: string[];
  requestId?: string; responseId?: string; promptBytes?: number;
};
type Routed<T> = { value: T; selection: LlmSelection; reused?: boolean };

function safeNonNegativeCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export async function runWithLlmRouting<T>(options: {
  workflow: LlmWorkflow; userId?: string; preferredModel?: string; preserveAssignment?: boolean;
  timeoutMs?: number; maxInferenceAttempts?: number; safeToRetry: boolean;
  capacityWaitSignal?: AbortSignal;
  beforeInference?: () => Promise<void>; usageContext?: Record<string, string | undefined>;
  taskAttribution?: TaskAttribution;
  capabilities?: string[]; allowVerifiedRecoveryProbe?: boolean; automaticInference?: AutomaticInference;
  invoke: (selection: LlmSelection) => Promise<InferenceResult<T>>;
}): Promise<Routed<T>> {
  const db = createSupabaseAdmin();
  const snapshot = await getLlmSnapshot(true);
  if (options.automaticInference && !options.userId) throw new Error("LLM_BLOCKED: automatic_identity_required");
  const emailTriage = options.workflow === "triage_email_event" && options.safeToRetry && options.automaticInference?.source === "email_triage";
  const messageId = options.usageContext?.messageId;
  const assigned = snapshot.models.find(m => m.id === options.preferredModel ||
    snapshot.connections.some(c => c.id === m.connection_id && `${c.provider}/${m.model_key}` === options.preferredModel));
  const triage = emailTriage ? { modelId: assigned?.id ?? null, messageId: messageId ?? null } : undefined;
  const guard = options.automaticInference && options.userId
    ? automaticGuard(db, options.userId, options.workflow, options.automaticInference, automaticRevision(snapshot, options.workflow), options.timeoutMs ?? 300000, options.safeToRetry, triage)
    : undefined;
  const check = async (reserve: boolean): Promise<Routed<T> | undefined> => {
    if (!guard) return;
    const state = await guard.prepare(reserve);
    if (state.status === "cached") return { ...(state.response as Routed<T>), reused: true };
    if (state.status !== (reserve ? "reserved" : "ready")) throw automaticGuardError(state);
  };
  const cached = await check(false);
  if (cached) return cached;
  const candidates = planLlmCandidates(snapshot, options.workflow, options.preferredModel,
    options.capabilities ?? requiredLlmCapabilities(options.workflow), Date.now(), options.preserveAssignment,
    options.allowVerifiedRecoveryProbe === true && options.safeToRetry === true && options.maxInferenceAttempts === 1).filter(selection=>isRoutableLlm(selection.connection.provider,selection.model.model_key));
  const taskAttribution = options.taskAttribution ?? resolveTaskAttribution(options.workflow, options.usageContext, randomUUID());
  const taskHash = hashTaskIdentity(taskAttribution.taskKind, taskAttribution.taskId);
  let blocked = "no_compatible_model";
  let uncertainOutcome = false;
  let inferenceAttempts = 0;
  let lastValue: unknown;
  const record = async (row: Record<string, unknown>) => {
    const { error } = await db.from("llm_request_activity").insert({
      user_id: options.userId ?? null, workflow: options.workflow,
      context_ids: {
        ...(options.usageContext ?? {}),
        taskKind: taskAttribution.taskKind,
        taskId: taskAttribution.taskId,
        taskHash,
      },
      ...(guard ? { inference_key: guard.key } : {}), ...row,
    });
    if (error) throw new Error("LLM_BLOCKED: usage_recording_unavailable");
  };
  for (const selection of candidates) {
    if (inferenceAttempts >= Math.min(options.maxInferenceAttempts ?? 3, 3)) break;
    const { data: lease, error } = await db.rpc("om_claim_llm_lease", {
      p_connection_id: selection.connection.id, p_version: selection.connection.applied_version,
      p_seconds: Math.ceil((options.timeoutMs ?? 300000) / 1000) + 30,
    });
    if (error) throw new Error("LLM_BLOCKED: capacity_check_unavailable");
    if (!lease) { blocked = "account_concurrency_limit"; continue; }
    let reserved = false;
    let releaseLease = true;
    try {
      const replay = await check(true);
      if (replay) return replay;
      reserved = Boolean(guard);
      try { await options.beforeInference?.(); }
      catch (error) {
        if (reserved) { await guard!.finish("not_started"); reserved = false; }
        throw error;
      }
      const started = Date.now();
      let observed: InferenceResult<T> | undefined;
      let failure: LlmCallFailure | undefined;
      try {
        inferenceAttempts++;
        observed = await options.invoke(selection);
        lastValue = observed.value;
        if (!observed.valid) {
          failure = new LlmCallFailure(observed.validationFailure ?? "invalid_output", !options.safeToRetry);
          if (observed.rejectionCode) failure.diagnostic = {stage: "provider_response", rejectionCode: observed.rejectionCode};
        }
      } catch (error) {
        failure = error instanceof LlmCallFailure ? error : new LlmCallFailure("unreachable", true);
      }
      if(failure&&["capacity_wait","rate_limited"].includes(failure.code)&&failure.beforeInference&&inferenceAttempts>1)failure=new LlmCallFailure("unreachable",true);
      if (options.workflow === "triage_email_event" && failure?.code === "invalid_output" && !failure.beforeInference && !failure.diagnostic?.rejectionCode) {
        failure.diagnostic = {stage:"provider_response", ...failure.diagnostic, rejectionCode:"invalid_provider_response"};
      }
      const stamp = new Date().toISOString();
      const latencyMs = Date.now() - started;
      const activityUsage = observed?.activityUsage ?? failure?.activityUsage ?? observed?.usage;
      const usageLedgerIds = observed?.usageLedgerIds ?? failure?.usageLedgerIds ?? [];
      const activity = {
        connection_id: selection.connection.id, model_id: selection.model.id, route_version: selection.routeVersion,
        latency_ms: latencyMs, outcome: failure?.code ?? "success",
        input_tokens: activityUsage?.inputTokens ?? observed?.inputTokens ?? null, output_tokens: activityUsage?.outputTokens ?? observed?.outputTokens ?? null,
        ...((activityUsage || failure?.diagnostic || usageLedgerIds.length > 0)
          ? {
              usage_details: {
                ...activityUsage?.raw,
                ...(failure?.diagnostic ? { failure: failure.diagnostic } : {}),
                ...(usageLedgerIds.length > 0 ? { usage_ledger_ids: usageLedgerIds } : {})
              }
            }
          : {}),
        runtime_request_id: observed?.requestId ?? failure?.diagnostic?.requestId ?? null, runtime_response_id: observed?.responseId ?? null,
        prompt_bytes: observed?.promptBytes ?? null,
      };
      const routed = observed ? { value: observed.value, selection } : undefined;
      // Settle even if telemetry insertion fails. A successful response remains
      // reusable, and an unknown outcome still spends its durable reservation.
      try { await record(activity); }
      finally {
        if (reserved) {
          const diagnostic = failure?.diagnostic;
          const outage = triage?.modelId === selection.model.id && failure?.code === "unreachable" && (diagnostic?.httpStatus && diagnostic.httpStatus >= 500 ||
            diagnostic?.causeCode && diagnostic.causeCode !== "ABORT_ERR" || diagnostic?.errorKind === "TimeoutError");
          const rejected = emailTriage && !failure?.beforeInference && (failure?.code === "invalid_output" || failure?.code === "assessment_validation_failed");
          const outcome = !failure ? "success" : rejected ? "rejected" : outage ?
            (failure.beforeInference ? "route_unavailable_before_call" : "route_outage") : failure.beforeInference ? "not_started" : "failure";
          await guard!.finish(outcome,
            failure ? undefined : routed, Boolean(failure?.uncertain && !failure.beforeInference && !options.safeToRetry));
          reserved = false;
        }
      }
      const raw = (activityUsage?.raw ?? {}) as Record<string, unknown>;
      const inputTokens = activityUsage?.inputTokens ?? observed?.inputTokens ?? 0;
      const outputTokens = activityUsage?.outputTokens ?? observed?.outputTokens ?? 0;
      const metered = raw.cost_pricing_version === LUNA_COST_PRICING.version;
      const fallbackCost = !metered && inputTokens > 0
        ? estimateLunaCost(selection.model.model_key, { prompt_tokens: inputTokens, completion_tokens: outputTokens })
        : null;
      const pricedCalls = metered ? safeNonNegativeCount(raw.cost_priced_calls) : (fallbackCost ? 1 : 0);
      const unknownCalls = metered ? safeNonNegativeCount(raw.cost_unpriced_calls) : (failure?.beforeInference ? 0 : (fallbackCost ? 0 : 1));
      const waitingCalls = failure && ["capacity_wait", "capacity_request_too_large", "rate_limited"].includes(failure.code) && failure.beforeInference ? 1 : 0;
      const callCount = pricedCalls + unknownCalls;
      const nanoUsd = metered ? safeNonNegativeCount(raw.cost_nano_usd) : (fallbackCost?.nanoUsd ?? 0);
      const cachedInputTokens = metered ? safeNonNegativeCount(raw.cost_cached_tokens) : (fallbackCost?.cachedTokens ?? 0);
      const cacheWrite30mTokens = metered ? safeNonNegativeCount(raw.cost_write_30m_tokens) : (fallbackCost?.writes30m ?? 0);
      const cacheWrite12hTokens = metered ? safeNonNegativeCount(raw.cost_write_12h_tokens) : (fallbackCost?.writes12h ?? 0);
      const reasoningTokens = metered ? safeNonNegativeCount(raw.cost_reasoning_tokens) : (fallbackCost?.reasoningTokens ?? 0);
      const stepStatus = !failure
        ? "succeeded"
        : failure.uncertain && !failure.beforeInference
          ? "interrupted"
          : "failed";
      await recordTaskSpendStep({
        userId: options.userId ?? null,
        taskKind: taskAttribution.taskKind,
        taskId: taskAttribution.taskId,
        workflow: options.workflow,
        backend: "native",
        status: stepStatus,
        startedAt: new Date(started).toISOString(),
        finishedAt: stamp,
        wallDurationMs: latencyMs,
        llmDurationMs: latencyMs,
        callCount,
        pricedCalls,
        unknownCalls,
        waitingCalls,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        cacheWrite30mTokens,
        cacheWrite12hTokens,
        reasoningTokens,
        totalTokens: activityUsage?.totalTokens ?? inputTokens + outputTokens,
        nanoUsd,
        pricingVersion: pricedCalls > 0 ? LUNA_COST_PRICING.version : null,
        usageLedgerIds,
        linkedWorkspaceTaskId: taskAttribution.linkedWorkspaceTaskId ?? null,
        linkedEmailMessageId: taskAttribution.linkedEmailMessageId ?? null,
      }, db);
      if (!failure) {
        await db.from("llm_connections").update({
          health: "working", checked_at: stamp, last_success_at: stamp, error_code: null, retry_after: null, credential_ready: true,
        }).eq("id", selection.connection.id).eq("applied_version", selection.connection.applied_version).eq("health", selection.connection.health);
        return routed!;
      }
      if(failure.diagnostic?.stage === "connection_resolution") {blocked="connection_resolution_unavailable";continue;}
      if(["capacity_wait","capacity_request_too_large"].includes(failure.code)){blocked=failure.code;break;}
      const health = ["invalid_output", "assessment_validation_failed"].includes(failure.code) ? "degraded" : failure.code;
      await db.from("llm_connections").update({
        health, error_code: failure.code, checked_at: stamp,
        retry_after: ["rate_limited", "unreachable"].includes(failure.code) ? new Date(Date.now() + 60000).toISOString() : null,
        ...(failure.code === "authentication_failed" ? { credential_ready: false } : {}),
      }).eq("id", selection.connection.id).eq("applied_version", selection.connection.applied_version);
      blocked = failure.code;
      uncertainOutcome = failure.uncertain && !failure.beforeInference && !options.safeToRetry;
      if (failure.uncertain && !failure.beforeInference) {
        // Preserve capacity until expiry: the failed remote request may still be running.
        releaseLease = false;
        if (!options.safeToRetry) break;
      }
    } finally {
      if (releaseLease) await db.from("llm_execution_leases").delete().eq("id", lease);
    }
  }
  if (!candidates.length) {
    await record({ outcome: blocked });
    // Fence configuration failures only. Stale health, provider rate limits and
    // concurrency use existing cooldowns and must not require a config edit.
    const route = snapshot.routes.find(r => r.workflow === options.workflow);
    const routedModels = snapshot.models.filter(m => route?.model_ids.includes(m.id));
    const configured = routedModels.some(m => m.enabled && snapshot.connections.some(c => c.id === m.connection_id && c.enabled && c.credential_ready !== false && c.health !== "insufficient_balance" && c.health !== "authentication_failed"));
    if (!configured) await guard?.block(blocked);
  }
  if (blocked === "account_concurrency_limit" && inferenceAttempts === 0 && options.capacityWaitSignal) {
    await delay(2_000, undefined, { signal: options.capacityWaitSignal });
    options.capacityWaitSignal.throwIfAborted();
    return runWithLlmRouting({ ...options, capacityWaitSignal: undefined });
  }
  throw new LlmRoutingFailure(`${uncertainOutcome ? "LLM_UNCERTAIN" : "LLM_BLOCKED"}: ${blocked}`, lastValue);
}
