export const TASK_KINDS = [
  "chat_run",
  "agent_background_task",
  "email_triage",
  "email_work_extraction",
  "email_label_policy",
  "email_draft",
  "email_summary",
  "updates_assessment",
  "calendar_intake",
  "calendar_review",
  "memory_job",
  "project_ai",
  "planning",
  "notes_assist",
  "today_focus",
  "outreach",
  "feedback_analysis",
  "admin_probe",
  "opencode_unattributed"
] as const;

export type TaskKind = (typeof TASK_KINDS)[number];

export type TaskAttribution = {
  taskKind: TaskKind;
  taskId: string;
  linkedWorkspaceTaskId?: string;
  linkedEmailMessageId?: string;
};

const TASK_KIND_SET = new Set<string>(TASK_KINDS);
const OPAQUE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LABEL_POLICY_WORKFLOWS = new Set([
  "propose_email_label",
  "propose_email_label_refinement",
  "propose_email_triage_rule",
  "compile_email_label_intent",
  "evaluate_email_label_intent",
  "evaluate_email_policies"
]);

const OUTREACH_WORKFLOWS = new Set([
  "structure_outreach_brief",
  "qualify_outreach_candidate",
  "draft_outreach_email"
]);

const PLANNING_WORKFLOWS = new Set([
  "propose_folder_tree",
  "revise_folder_tree",
  "generate_indexes",
  "generate_agent_skill"
]);

const EMAIL_SUMMARY_WORKFLOWS = new Set([
  "process_email_event",
  "email_research",
  "learn_from_sent_email"
]);

export function isTaskKind(value: unknown): value is TaskKind {
  return typeof value === "string" && TASK_KIND_SET.has(value);
}

export function sanitizeOpaqueTaskId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return OPAQUE_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function isUuidString(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

export function formatTaskHeader(attribution: Pick<TaskAttribution, "taskKind" | "taskId">): string | undefined {
  if (!isTaskKind(attribution.taskKind)) return undefined;
  const opaqueId = sanitizeOpaqueTaskId(attribution.taskId);
  return opaqueId ? `${attribution.taskKind}:${opaqueId}` : undefined;
}

export function resolveTaskKind(workflow: string, usageContext?: Record<string, string | undefined>): TaskKind {
  const purpose = usageContext?.purpose;
  const surface = usageContext?.surface;

  if (usageContext?.taskId) return "agent_background_task";
  if (purpose === "email_draft_quality" || purpose === "today_email_draft" || purpose === "email_draft") return "email_draft";
  if (purpose === "project_chat" || purpose === "project_correspondence") return "project_ai";
  if (purpose === "goal_planning" || purpose === "studio_planning") return "planning";
  if (purpose === "calendar_merge_preview" || purpose === "calendar_review") return "calendar_review";
  if (
    purpose === "relationship_tag_suggestion" ||
    purpose === "affiliation_discovery" ||
    usageContext?.memoryReconciliationJobId ||
    usageContext?.noteId ||
    usageContext?.summaryInputKey
  ) {
    return "memory_job";
  }
  if (surface === "notes_assist") return "notes_assist";
  if (surface === "today_focus") return "today_focus";
  if (surface === "calendar_intake") return "calendar_intake";
  if (purpose === "feedback_analysis" || workflow === "product_feedback_analysis") return "feedback_analysis";
  if (workflow === "triage_email_event") return "email_triage";
  if (workflow === "propose_workspace_updates_from_email") return "email_work_extraction";
  if (LABEL_POLICY_WORKFLOWS.has(workflow)) return "email_label_policy";
  if (OUTREACH_WORKFLOWS.has(workflow)) return "outreach";
  if (workflow === "manage_memory" || workflow === "bootstrap_profile") return "memory_job";
  if (PLANNING_WORKFLOWS.has(workflow)) return "planning";
  if (workflow === "summarize_email_report") {
    return usageContext?.jobId ? "updates_assessment" : "email_summary";
  }
  if (EMAIL_SUMMARY_WORKFLOWS.has(workflow)) return "email_summary";
  if (workflow === "chat" && (usageContext?.jobId || (usageContext?.messageId && !usageContext?.runId && !usageContext?.clientTurnId))) {
    return "updates_assessment";
  }
  if (workflow === "chat") return "chat_run";
  return "chat_run";
}

export function resolveTaskAttribution(
  workflow: string,
  usageContext?: Record<string, string | undefined>,
  fallbackId?: string
): TaskAttribution {
  const explicitKind = isTaskKind(usageContext?.taskKind) ? usageContext.taskKind : undefined;
  const taskKind = explicitKind ?? resolveTaskKind(workflow, usageContext);

  const taskId =
    sanitizeOpaqueTaskId(usageContext?.taskId) ??
    sanitizeOpaqueTaskId(usageContext?.jobId) ??
    sanitizeOpaqueTaskId(usageContext?.memoryReconciliationJobId) ??
    sanitizeOpaqueTaskId(usageContext?.runId) ??
    sanitizeOpaqueTaskId(usageContext?.clientTurnId) ??
    sanitizeOpaqueTaskId(usageContext?.noteId) ??
    sanitizeOpaqueTaskId(usageContext?.candidateId) ??
    sanitizeOpaqueTaskId(usageContext?.messageId) ??
    sanitizeOpaqueTaskId(usageContext?.conversationId) ??
    sanitizeOpaqueTaskId(usageContext?.sourceId) ??
    sanitizeOpaqueTaskId(usageContext?.contextKey) ??
    sanitizeOpaqueTaskId(fallbackId) ??
    crypto.randomUUID();

  const linkedEmailMessageId = isUuidString(usageContext?.messageId)
    ? usageContext.messageId.trim()
    : isUuidString(usageContext?.sourceId)
      ? usageContext.sourceId.trim()
      : undefined;

  const linkedWorkspaceTaskId = isUuidString(usageContext?.workspaceTaskId)
    ? usageContext.workspaceTaskId.trim()
    : undefined;

  return {
    taskKind,
    taskId,
    ...(linkedWorkspaceTaskId ? { linkedWorkspaceTaskId } : {}),
    ...(linkedEmailMessageId ? { linkedEmailMessageId } : {})
  };
}
