import { summarizeAccountPlan, type AccountPlan } from "@/lib/account-plan";
import { agentBackend } from "@/lib/agent-backend";
import type { AiCapabilities, AiReadinessReason } from "@/lib/ai-capabilities";
import { effectiveLlmHealth, requiredLlmCapabilities, type LlmSnapshot, type LlmWorkflow } from "@/lib/llm-admin";
import { isRoutableLlm } from "@/lib/llm-canonical";
import { routedModel } from "@/lib/llm-routing";
import { getEmailMatchingEntitlement } from "./email-matching-entitlements";
import { getLlmSnapshot } from "./llm-admin-store";
import { brokerConfigured, configuredConnection, configuredConnections, LOCAL_AI_RUNTIME_REF } from "./model-call/connection";
import { getTrialUsage, trialCapReached } from "./new-account-trial";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * AI readiness: one answer to "is AI ready for this person (and workflow)?",
 * with one reason when it is not. It is built from the plan's entitlement,
 * the saved provider, a route with a model that could take the call, and that
 * connection's health. Every place that gates AI reads it.
 */

type DB = Pick<ReturnType<typeof createSupabaseAdmin>, "from"> & Partial<Pick<ReturnType<typeof createSupabaseAdmin>, "rpc">>;
type Env = Record<string, string | undefined>;
export type ModelReadiness = Exclude<AiReadinessReason, "not_entitled">;

/**
 * Whether a routed model could take a call now, people aside. Without a
 * workflow, any route counts. A connection counts only where this server can
 * reach it: through the hosted broker, its own configuration, the provider
 * saved in the desktop app, or the OpenClaw gateway when that runtime serves AI.
 */
export function connectionReadiness(snapshot: LlmSnapshot, options: { workflow?: LlmWorkflow; env?: Env; now?: number } = {}): ModelReadiness {
  const { workflow, env = process.env, now = Date.now() } = options;
  const backend = agentBackend(env);
  const broker = brokerConfigured(env);
  let configured: Record<string, unknown> = {};
  try { configured = configuredConnections(env); } catch { /* A broken configuration reaches nothing. */ }
  const reachable = (connection: LlmSnapshot["connections"][number]) => {
    if (backend === "openclaw") return Boolean(env.OPENCLAW_GATEWAY_URL?.trim());
    if (broker) return true;
    if (Object.hasOwn(configured, connection.runtime_ref)) {
      try { configuredConnection(configured[connection.runtime_ref]); return true; } catch { return false; }
    }
    return env.ALBARQUE_DESKTOP === "1" && connection.runtime_ref === LOCAL_AI_RUNTIME_REF && connection.credential_ready !== false;
  };
  const capabilities = workflow ? requiredLlmCapabilities(workflow) : ["json"];
  let rejected = false, cooling = false;
  for (const route of snapshot.routes) {
    if (workflow && route.workflow !== workflow) continue;
    for (const id of route.model_ids) {
      const routed = routedModel(snapshot, id, capabilities);
      if (!routed || !isRoutableLlm(routed.connection.provider, routed.model.model_key, env) || !reachable(routed.connection)) continue;
      const { connection } = routed;
      const health = effectiveLlmHealth(connection, now);
      if (health === "authentication_failed" || health === "insufficient_balance") { rejected = true; continue; }
      if ((connection.retry_after && Date.parse(connection.retry_after) > now) || health === "rate_limited" || health === "unreachable") { cooling = true; continue; }
      // A connection not checked lately is still worth a call: the call itself finds out.
      if (health === "working" || health === "degraded" || health === "untested") return "ready";
    }
  }
  // A model that comes back by itself is the nearer answer than a key someone must fix.
  return cooling ? "cooling_down" : rejected ? "key_rejected" : "not_connected";
}

/** connectionReadiness, from the stored connections and routes. */
export async function modelReadiness(workflow?: LlmWorkflow, env: Env = process.env) {
  return connectionReadiness(await getLlmSnapshot(true), { workflow, env });
}

/**
 * Whether queued AI work should wait instead of running now: the provider asked
 * us to wait, or rejected the key. Both are expected to clear (by themselves or
 * once the key is fixed), so a queue leaves its jobs for a later pass rather
 * than consuming them without AI. With no provider at all ("not_connected") the
 * jobs are still consumed as before, so a person without AI builds no backlog.
 */
export async function aiTemporarilyUnavailable(workflow?: LlmWorkflow) {
  const reason = await modelReadiness(workflow);
  return reason === "cooling_down" || reason === "key_rejected";
}

/** Whether AI is ready for this person, for one workflow or for any. */
export async function getAiCapabilities(userId: string, db?: DB, workflow?: LlmWorkflow): Promise<AiCapabilities & { plan: AccountPlan }> {
  const entitlement = await getEmailMatchingEntitlement(userId, db);
  const plan = summarizeAccountPlan(entitlement);
  // A new-account trial stops granting AI once its stored token cap is used, even before it ends.
  // Like the entitlement read, a failed usage read throws instead of granting access.
  const trialLimited = plan.tier === "pro" && plan.source === "temporary_trial" && plan.status === "trial" &&
    trialCapReached(await getTrialUsage(userId, db?.rpc ? db as Parameters<typeof getTrialUsage>[1] : undefined));
  const permitted = plan.tier === "pro" && !trialLimited;
  const reason: AiReadinessReason = permitted ? await modelReadiness(workflow) : "not_entitled";
  return {
    plan, reason, available: reason === "ready", permitted, accessStartedAt: entitlement.accessStartedAt,
    ...(permitted ? {} : { entitlement: trialLimited ? "trial_limit_reached" as const : "upgrade_required" as const }),
    ...(process.env.ALBARQUE_DESKTOP === "1" ? { ownProvider: true } : {}),
    ...(entitlement.upgradeUrl ? { upgradeUrl: entitlement.upgradeUrl } : {}),
  };
}

const ACCESS_MESSAGES: Record<Exclude<AiReadinessReason, "ready">, string> = {
  not_entitled: "AI assistance requires a paid plan. Manual features remain available.",
  not_connected: "AI is not connected. Manual features remain available.",
  key_rejected: "The AI provider rejected the saved key. Manual features remain available.",
  cooling_down: "The AI provider asked us to wait. Try again shortly.",
};

export class AiAccessError extends Error {
  readonly code: "AI_UPGRADE_REQUIRED" | "AI_RUNTIME_UNAVAILABLE";
  readonly status: number;
  constructor(readonly capabilities: AiCapabilities) {
    super(ACCESS_MESSAGES[capabilities.reason === "ready" ? "not_connected" : capabilities.reason]);
    this.name = "AiAccessError";
    this.code = capabilities.reason === "not_entitled" ? "AI_UPGRADE_REQUIRED" : "AI_RUNTIME_UNAVAILABLE";
    this.status = capabilities.reason === "not_entitled" ? 403 : 503;
  }
}

export async function requireAiAccess(userId: string, db?: DB, workflow?: LlmWorkflow) {
  const capabilities = await getAiCapabilities(userId, db, workflow);
  if (!capabilities.available) throw new AiAccessError(capabilities);
  return capabilities;
}

/** The queue error that defers a job while AI is permitted but not ready. */
export const AI_RUNTIME_SETUP_REQUIRED = "LLM_BLOCKED: runtime_setup_required";

/**
 * Whether a queued AI job runs now. "skip" consumes it without inference: AI is not permitted, or
 * the job was queued before the current access period began. "defer" means AI is permitted but not
 * ready (no provider, a rejected key, or a provider asking us to wait), so the job waits, not lost.
 */
export async function aiJobAdmission(userId: string, createdAt: string | undefined, db?: DB, workflow?: LlmWorkflow): Promise<"run" | "skip" | "defer"> {
  const ai = await getAiCapabilities(userId, db, workflow);
  if (!ai.permitted) return "skip";
  if (ai.accessStartedAt && !(typeof createdAt === "string" && Date.parse(createdAt) >= Date.parse(ai.accessStartedAt))) return "skip";
  return ai.available ? "run" : "defer";
}

/** Old queued jobs are consumed without inference after any access transition. */
export async function canRunAiJob(userId: string, createdAt: string | undefined, db?: DB, workflow?: LlmWorkflow) {
  return await aiJobAdmission(userId, createdAt, db, workflow) === "run";
}

/** Like canRunAiJob, but throws the deferrable runtime error instead of returning false for "defer". */
export async function requireAiJobAdmission(userId: string, createdAt: string | undefined, db?: DB, workflow?: LlmWorkflow) {
  const admission = await aiJobAdmission(userId, createdAt, db, workflow);
  if (admission === "defer") throw new Error(AI_RUNTIME_SETUP_REQUIRED);
  return admission === "run";
}
