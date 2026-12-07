import { createHash, randomUUID } from "node:crypto";
import type { AgentRequestPayload, AgentRuntimeContext } from "@/lib/types";
import type { LlmSnapshot } from "@/lib/llm-admin";
import type { createSupabaseAdmin } from "./supabase-admin";

export type AutomaticInference = { source: string; key: string };
type DB = Pick<ReturnType<typeof createSupabaseAdmin>, "rpc">;
type Prepared = { status: string; response?: unknown; reason?: string; attempt?: number };

/** Exclude delivery/lease identifiers: they change on retries, not source changes. */
export function automaticInferenceContext(
  payload: AgentRequestPayload, context: AgentRuntimeContext | undefined,
): AutomaticInference | undefined {
  if (context?.automaticInference === false) return;
  if (context?.automaticInference) return context.automaticInference;
  if (!context?.backgroundPrompt && payload.mode === "chat") return;
  const { workspaceSnapshot: _workspace, conversationId: _conversation, activeSessionId: _session, ...source } = payload;
  return {
    source: payload.mode,
    key: stableHash(context?.backgroundPrompt ? { mode: payload.mode, prompt: context.backgroundPrompt } : source),
  };
}

export function stableHash(value: unknown): string {
  function canonical(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)]));
    return v;
  }
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export function automaticRevision(snapshot: LlmSnapshot, workflow: string) {
  const route = snapshot.routes.find(r => r.workflow === workflow);
  const models = snapshot.models.filter(m => route?.model_ids.includes(m.id));
  const ids = new Set(models.map(m => m.connection_id));
  return stableHash({
    route, models: models.map(m => ({ id: m.id, enabled: m.enabled, verified: m.verified_version })),
    connections: snapshot.connections.filter(c => ids.has(c.id)).map(c => ({
      id: c.id, enabled: c.enabled, desired: c.desired_version, applied: c.applied_version,
      credentialReady: c.credential_ready,
    })),
  });
}

export function automaticGuard(db: DB, userId: string, workflow: string, context: AutomaticInference, revision: string, timeoutMs: number, safeToRetry: boolean, triage?: { messageId: string | null; modelId: string | null }) {
  const owner = randomUUID();
  const args = { p_user: userId, p_workflow: `${workflow}:${context.source}`, p_context: stableHash(context.key) };
  async function rpc(name: string, params: Record<string, unknown>) {
    const { data, error } = await db.rpc(name, { ...args, ...params });
    if (error) throw new Error("LLM_BLOCKED: automatic_accounting_unavailable");
    return data;
  }
  return {
    key: args.p_context,
    async prepare(reserve: boolean): Promise<Prepared> {
      const data = await rpc(triage ? "om_prepare_triage_inference" : "om_prepare_automatic_inference", { ...(triage && {p_message: triage.messageId, p_model: triage.modelId}), p_revision: revision, p_owner: owner, p_seconds: Math.ceil(timeoutMs / 1000) + 60, p_reserve: reserve, p_safe: safeToRetry }) as Prepared | null;
      if (!data || typeof data.status !== "string") throw new Error("LLM_BLOCKED: automatic_accounting_unavailable");
      return data;
    },
    async finish(outcome: "success" | "failure" | "not_started" | "route_outage" | "route_unavailable_before_call" | "rejected", response?: unknown, uncertain = false) {
      const settled = await rpc(triage ? "om_finish_triage_inference" : "om_finish_automatic_inference", { ...(triage && {p_revision: revision, p_model: triage.modelId}), p_owner: owner, p_outcome: outcome, p_response: response ?? null, p_uncertain: uncertain });
      if (settled !== true) throw new Error("LLM_BLOCKED: automatic_settlement_unconfirmed");
    },
    async block(reason: string) {
      await rpc("om_block_automatic_inference", { p_revision: revision, p_reason: reason });
    },
  };
}

export function automaticGuardError(state: Prepared): Error {
  const prefix = state.status === "uncertain" ? "LLM_UNCERTAIN" : "LLM_BLOCKED";
  return new Error(`${prefix}: automatic_${state.status}`);
}
