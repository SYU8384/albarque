import { summarizeAccountPlan, type AccountPlan } from "@/lib/account-plan";
import type { AiCapabilities } from "@/lib/ai-capabilities";
import { getEmailMatchingEntitlement } from "./email-matching-entitlements";
import { getTrialUsage, trialCapReached } from "./new-account-trial";
import { createSupabaseAdmin } from "./supabase-admin";

type DB = Pick<ReturnType<typeof createSupabaseAdmin>, "from"> & Partial<Pick<ReturnType<typeof createSupabaseAdmin>, "rpc">>;

export function aiRuntimeAvailable() {
  return (!process.env.ALBARQUE_AGENT_RUNTIME||process.env.ALBARQUE_AGENT_RUNTIME==="native") ? Boolean(process.env.ALBARQUE_DIRECT_CONNECTIONS?.trim()||(process.env.ALBARQUE_RUNTIME_URL?.trim()&&process.env.ALBARQUE_RUNTIME_TOKEN?.trim())) : process.env.ALBARQUE_AGENT_RUNTIME==="openclaw"&&Boolean(process.env.OPENCLAW_GATEWAY_URL?.trim());
}

export async function getAiCapabilities(userId: string, db?: DB): Promise<AiCapabilities & { plan: AccountPlan }> {
  const entitlement = await getEmailMatchingEntitlement(userId, db);
  const plan = summarizeAccountPlan(entitlement);
  // A new-account trial stops granting AI once its stored token cap is used, even before it ends.
  // Like the entitlement read, a failed usage read throws instead of granting access.
  const trialLimited = plan.tier === "pro" && plan.source === "temporary_trial" && plan.status === "trial" &&
    trialCapReached(await getTrialUsage(userId, db?.rpc ? db as Parameters<typeof getTrialUsage>[1] : undefined));
  const permitted = plan.tier === "pro" && !trialLimited;
  const runtimeAvailable = aiRuntimeAvailable();
  return {
    plan, accessStartedAt: entitlement.accessStartedAt, permitted, runtimeAvailable, available: permitted && runtimeAvailable,
    reason: trialLimited ? "trial_limit_reached" : !permitted ? "upgrade_required" : !runtimeAvailable ? "runtime_unavailable" : "available",
    ...(entitlement.upgradeUrl ? { upgradeUrl: entitlement.upgradeUrl } : {}),
  };
}

export class AiAccessError extends Error {
  readonly code: "AI_UPGRADE_REQUIRED" | "AI_RUNTIME_UNAVAILABLE";
  readonly status: number;
  constructor(readonly capabilities: AiCapabilities) {
    super(capabilities.permitted ? "AI assistance is temporarily unavailable. Manual features remain available." : "AI assistance requires a paid plan. Manual features remain available.");
    this.name = "AiAccessError";
    this.code = capabilities.permitted ? "AI_RUNTIME_UNAVAILABLE" : "AI_UPGRADE_REQUIRED";
    this.status = capabilities.permitted ? 503 : 403;
  }
}

export async function requireAiAccess(userId: string, db?: DB) {
  const capabilities = await getAiCapabilities(userId, db);
  if (!capabilities.available) throw new AiAccessError(capabilities);
  return capabilities;
}

/** The queue error that defers a job while AI is permitted but no runtime is configured. */
export const AI_RUNTIME_SETUP_REQUIRED = "LLM_BLOCKED: runtime_setup_required";

/**
 * Whether a queued AI job runs now. "skip" consumes it without inference: AI is not permitted, or
 * the job was queued before the current access period began. "defer" means AI is permitted but no
 * runtime is configured (for example after a faulty deploy), so the job must wait, not be lost.
 */
export async function aiJobAdmission(userId: string, createdAt: string | undefined, db?: DB): Promise<"run" | "skip" | "defer"> {
  const ai = await getAiCapabilities(userId, db);
  if (!ai.permitted) return "skip";
  if (ai.accessStartedAt && !(typeof createdAt === "string" && Date.parse(createdAt) >= Date.parse(ai.accessStartedAt))) return "skip";
  return ai.runtimeAvailable ? "run" : "defer";
}

/** Old queued jobs are consumed without inference after any access transition. */
export async function canRunAiJob(userId: string, createdAt: string | undefined, db?: DB) {
  return await aiJobAdmission(userId, createdAt, db) === "run";
}

/** Like canRunAiJob, but throws the deferrable runtime error instead of returning false for "defer". */
export async function requireAiJobAdmission(userId: string, createdAt: string | undefined, db?: DB) {
  const admission = await aiJobAdmission(userId, createdAt, db);
  if (admission === "defer") throw new Error(AI_RUNTIME_SETUP_REQUIRED);
  return admission === "run";
}