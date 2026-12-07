export type AutomaticWorkflowStatus = { user_id: string; user_label?: string; workflow: string; consecutive_failures: number; paused_at: string | null; active_until: string | null; resumed_at: string | null };
export type WorkflowSummary = { workflow: string; total: number; paused: number; active: number; notPaused: number };
export const PRODUCT_WORKFLOWS = ["chat:email_summary", "triage_email_event:email_triage", "chat:email_work", "propose_workspace_updates_from_email:email_work", "summarize_email_report:email_report", "manage_memory:conversation-summary-v1", "evaluate_email_policies:evaluate_email_policies"];
export const INTERNAL_WORKFLOWS = "internal";
export const WORKFLOW_PAGE_SIZE = 20;
export function workflowState(row: AutomaticWorkflowStatus, now = Date.now()): "paused" | "active" | "notPaused" {
  return row.paused_at ? "paused" : row.active_until && Date.parse(row.active_until) > now ? "active" : "notPaused";
}
export function summarizeWorkflows(rows: AutomaticWorkflowStatus[]): WorkflowSummary[] {
  const groups = new Map<string, WorkflowSummary>();
  const now = Date.now();
  for (const row of rows) {
    const key = PRODUCT_WORKFLOWS.includes(row.workflow) ? row.workflow : INTERNAL_WORKFLOWS;
    const group = groups.get(key) ?? { workflow: key, total: 0, paused: 0, active: 0, notPaused: 0 };
    group.total++;
    group[workflowState(row, now)]++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.paused - a.paused || a.workflow.localeCompare(b.workflow));
}
