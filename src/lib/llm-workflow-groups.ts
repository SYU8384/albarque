import type { LlmSnapshot, LlmWorkflow } from "./llm-admin";

/** Product workflows, not one settings card per internal agent mode. */
export const LLM_WORKFLOW_GROUPS = [
  { id: "manager", operations: ["chat", "manage_memory", "bootstrap_profile"],
    compatibility: ["propose_folder_tree", "revise_folder_tree", "generate_indexes", "generate_agent_skill"] },
  { id: "inbox", operations: ["triage_email_event", "propose_email_label", "propose_email_label_refinement", "propose_email_triage_rule", "compile_email_label_intent", "evaluate_email_label_intent", "evaluate_email_policies"], compatibility: [] },
  { id: "work", operations: ["propose_workspace_updates_from_email"], compatibility: [] },
  { id: "email_assistance", operations: ["process_email_event", "summarize_email_report", "email_research", "learn_from_sent_email"], compatibility: [] },
  { id: "outreach", operations: ["structure_outreach_brief", "qualify_outreach_candidate", "draft_outreach_email"], compatibility: [] },
  { id: "feedback", operations: ["product_feedback_analysis"], compatibility: [] },
] as const satisfies readonly { id: string; operations: readonly LlmWorkflow[]; compatibility: readonly LlmWorkflow[] }[];
export type LlmWorkflowGroup = (typeof LLM_WORKFLOW_GROUPS)[number];
export type LlmWorkflowGroupId = LlmWorkflowGroup["id"];
export const liveLlmOperations: readonly LlmWorkflow[] = LLM_WORKFLOW_GROUPS.flatMap((g) => [...g.operations]);
export function groupOperations(group: LlmWorkflowGroup): LlmWorkflow[] {
  return [...group.operations, ...group.compatibility];
}
export function groupRouting(snapshot: LlmSnapshot, group: LlmWorkflowGroup) {
  const versions = Object.fromEntries(groupOperations(group).map((mode) => [mode, snapshot.routes.find((r) => r.workflow === mode)?.version ?? 0]));
  const routes = group.operations.map((mode) => snapshot.routes.find((r) => r.workflow === mode)?.model_ids ?? []);
  const uniform = routes.every((ids) => JSON.stringify(ids) === JSON.stringify(routes[0]));
  return { versions, mixed: !uniform, modelIds: uniform ? routes[0] : [] };
}
