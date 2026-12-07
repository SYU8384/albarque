import { LLM_WORKFLOW_GROUPS, liveLlmOperations } from "./llm-workflow-groups";
export const LLM_WORKFLOWS = [
  "chat",
  "manage_memory",
  "bootstrap_profile",
  "propose_folder_tree",
  "revise_folder_tree",
  "generate_indexes",
  "generate_agent_skill",
  "process_email_event",
  "triage_email_event",
  "propose_workspace_updates_from_email",
  "summarize_email_report",
  "propose_email_label",
  "propose_email_label_refinement",
  "propose_email_triage_rule",
  "compile_email_label_intent",
  "evaluate_email_label_intent",
  "evaluate_email_policies",
  "structure_outreach_brief",
  "qualify_outreach_candidate",
  "draft_outreach_email",
  "email_research",
  "learn_from_sent_email",
  "product_feedback_analysis",
] as const;
export type LlmWorkflow = (typeof LLM_WORKFLOWS)[number];
export type LlmHealth =
  | "working"
  | "degraded"
  | "insufficient_balance"
  | "authentication_failed"
  | "rate_limited"
  | "unreachable"
  | "untested"
  | "disabled";
export type LlmConnection = {
  deleted_at?: string | null;
  id: string;
  name: string;
  provider: string;
  account_scope: string;
  enabled: boolean;
  runtime_ref: string;
  desired_version: number;
  applied_version: number;
  health: LlmHealth;
  checked_at: string | null;
  last_success_at: string | null;
  error_code: string | null;
  max_concurrency: number;
  credential_ready?: boolean | null;
  retry_after?: string | null;
};
export type LlmModel = {
  id: string;
  connection_id: string;
  model_key: string;
  name: string;
  capabilities: string[];
  verified_at: string | null;
  verified_version?: number | null;
  enabled: boolean;
};
export type LlmRoute = { workflow: LlmWorkflow; model_ids: string[]; version: number };
type LlmActivity = {
  id: string;
  connection_id: string | null;
  model_id: string | null;
  workflow: string;
  outcome: string;
  latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: string;
};
type LlmOperation = {
  id: string;
  action: string;
  connection_id: string | null;
  status: "pending" | "applied" | "failed";
  before_state?: unknown;
  after_state?: unknown;
  error_code: string | null;
  created_at: string;
};
export type LlmSnapshot = {
  connections: LlmConnection[];
  models: LlmModel[];
  routes: LlmRoute[];
  activity: LlmActivity[];
  operations: LlmOperation[];
  checks?: Array<{
    model_id: string;
    version: number;
    valid: boolean;
    capabilities: string[];
    checked_at: string;
  }>;
  blockedJobs: number;
};
export const LLM_HEALTH_LABELS: Record<LlmHealth, string> = {
  working: "Working",
  degraded: "Degraded",
  insufficient_balance: "Insufficient balance",
  authentication_failed: "Authentication failed",
  rate_limited: "Rate limited",
  unreachable: "Unreachable",
  untested: "Untested",
  disabled: "Disabled",
};
export function effectiveLlmHealth(c: LlmConnection, now = Date.now()): LlmHealth {
  if (!c.enabled) return "disabled";
  if (["authentication_failed", "insufficient_balance"].includes(c.health)) return c.health;
  if (
    !c.checked_at ||
    now - Date.parse(c.checked_at) > 600_000 ||
    !Number.isFinite(Date.parse(c.checked_at))
  )
    return "untested";
  if (
    ["rate_limited", "unreachable"].includes(c.health) &&
    c.retry_after &&
    Date.parse(c.retry_after) <= now &&
    c.last_success_at
  )
    return "degraded";
  return ["working", "degraded"].includes(c.health) && (!c.last_success_at || !c.applied_version)
    ? "untested"
    : c.health;
}
export function summarizeLlms(s: LlmSnapshot, now = Date.now()) {
  const enabled = s.connections.filter((c) => c.enabled);
  const available = enabled.filter(
    (c) =>
      ["working", "degraded"].includes(effectiveLlmHealth(c, now)) &&
      (!c.retry_after || Date.parse(c.retry_after) <= now),
  );
  const availableIds = new Set(available.map((c) => c.id));
  const usable = new Set(
    s.models
      .filter(
        (m) =>
          m.enabled &&
          m.verified_at &&
          availableIds.has(m.connection_id) &&
          m.verified_version ===
            s.connections.find((c) => c.id === m.connection_id)?.applied_version,
      )
      .map((m) => m.id),
  );
  const routes = liveLlmOperations.map(
    (workflow) =>
      s.routes.find((r) => r.workflow === workflow) ?? { workflow, model_ids: [], version: 0 },
  );
  const supports = (id: string, workflow: LlmWorkflow) =>
    usable.has(id) &&
    requiredLlmCapabilities(workflow).every((cap) =>
      s.models.find((m) => m.id === id)?.capabilities.includes(cap),
    );
  const affected = routes.filter(
    (r) => !r.model_ids.length || r.model_ids.some((id) => !supports(id, r.workflow)),
  );
  const blocked = routes.filter((r) => !r.model_ids.some((id) => supports(id, r.workflow)));
  const state =
    !enabled.length || enabled.every((c) => effectiveLlmHealth(c, now) === "untested")
      ? "Unknown"
      : !available.length
        ? "Unavailable"
        : available.length < enabled.length ||
            affected.length ||
            enabled.some((c) => effectiveLlmHealth(c, now) !== "working")
          ? "Degraded"
          : "Working";
  return {
    state,
    available: available.length,
    enabled: enabled.length,
    affectedWorkflows: LLM_WORKFLOW_GROUPS.filter((g) => g.operations.some((mode) => affected.some((r) => r.workflow === mode))).length,
    blockedWorkflows: LLM_WORKFLOW_GROUPS.filter((g) => g.operations.some((mode) => blocked.some((r) => r.workflow === mode))).length,
    blockedJobs: s.blockedJobs,
    checkedAt:
      enabled
        .map((c) => c.checked_at)
        .filter((v): v is string => !!v)
        .sort()[0] ?? null,
    issue:
      enabled.find((c) => Boolean(c.error_code) || effectiveLlmHealth(c, now) !== "working") ??
      null,
  };
}
export function classifyLlmFailure(
  status: number,
  code?: unknown,
): "authentication_failed" | "insufficient_balance" | "rate_limited" | "unreachable" | "invalid_output" {
  if (
    code === "insufficient_balance" ||
    code === "authentication_failed" ||
    code === "rate_limited" ||
    code === "invalid_output" ||
    code === "unreachable"
  )
    return code;
  return status === 402 ? "insufficient_balance" : status === 401 || status === 403
    ? "authentication_failed"
    : status === 429
      ? "rate_limited"
      : "unreachable";
}

export function requiredLlmCapabilities(workflow: LlmWorkflow): string[] {
  return ["propose_workspace_updates_from_email", "product_feedback_analysis"].includes(workflow)
    ? ["json"]
    : ["json", "tools"];
}
