import { describe, expect, it } from "vitest";
import {
  formatTaskHeader,
  resolveTaskAttribution,
  sanitizeOpaqueTaskId,
  TASK_KINDS
} from "./task-spend";

describe("task-spend attribution", () => {
  it("maps every major workflow and context shape into canonical TaskKinds", () => {
    expect(resolveTaskAttribution("chat", { taskId: "11111111-1111-4111-8111-111111111111" })).toEqual({
      taskKind: "agent_background_task",
      taskId: "11111111-1111-4111-8111-111111111111"
    });
    expect(resolveTaskAttribution("chat", { runId: "run-1", clientTurnId: "turn-1" })).toEqual({
      taskKind: "chat_run",
      taskId: "run-1"
    });
    expect(resolveTaskAttribution("chat", { runId: "run-1", purpose: "email_draft_quality" })).toEqual({
      taskKind: "email_draft",
      taskId: "run-1"
    });
    expect(resolveTaskAttribution("chat", { purpose: "project_chat" }, "proj-1")).toEqual({
      taskKind: "project_ai",
      taskId: "proj-1"
    });
    expect(resolveTaskAttribution("chat", { purpose: "goal_planning", runId: "goal-run-1" })).toEqual({
      taskKind: "planning",
      taskId: "goal-run-1"
    });
    expect(resolveTaskAttribution("triage_email_event", { messageId: "22222222-2222-4222-8222-222222222222" })).toEqual({
      taskKind: "email_triage",
      taskId: "22222222-2222-4222-8222-222222222222",
      linkedEmailMessageId: "22222222-2222-4222-8222-222222222222"
    });
    expect(resolveTaskAttribution("propose_workspace_updates_from_email", { jobId: "job-1", workspaceTaskId: "33333333-3333-4333-8333-333333333333" })).toEqual({
      taskKind: "email_work_extraction",
      taskId: "job-1",
      linkedWorkspaceTaskId: "33333333-3333-4333-8333-333333333333"
    });
    expect(resolveTaskAttribution("evaluate_email_policies", { jobId: "pol-1" }).taskKind).toBe("email_label_policy");
    expect(resolveTaskAttribution("chat", { jobId: "upd-1", messageId: "44444444-4444-4444-8444-444444444444" })).toEqual({
      taskKind: "updates_assessment",
      taskId: "upd-1",
      linkedEmailMessageId: "44444444-4444-4444-8444-444444444444"
    });
    expect(resolveTaskAttribution("chat", { jobId: "cal-1", purpose: "calendar_review" }).taskKind).toBe("calendar_review");
    expect(resolveTaskAttribution("chat", { surface: "calendar_intake" }, "intake-1").taskKind).toBe("calendar_intake");
    expect(resolveTaskAttribution("chat", { surface: "notes_assist" }, "note-req-1").taskKind).toBe("notes_assist");
    expect(resolveTaskAttribution("chat", { surface: "today_focus" }, "focus-1").taskKind).toBe("today_focus");
    expect(resolveTaskAttribution("manage_memory", { memoryReconciliationJobId: "mem-1" }).taskKind).toBe("memory_job");
    expect(resolveTaskAttribution("draft_outreach_email", { candidateId: "cand-1" }).taskKind).toBe("outreach");
    expect(resolveTaskAttribution("product_feedback_analysis", {}, "fb-1").taskKind).toBe("feedback_analysis");
  });

  it("sanitizes opaque task IDs and rejects prose", () => {
    expect(sanitizeOpaqueTaskId("  run_abc-123:step1  ")).toBe("run_abc-123:step1");
    expect(sanitizeOpaqueTaskId("hello world prompt")).toBeUndefined();
    expect(sanitizeOpaqueTaskId("   ")).toBeUndefined();
    expect(sanitizeOpaqueTaskId("x".repeat(129))).toBeUndefined();
    expect(formatTaskHeader({ taskKind: "chat_run", taskId: "turn-42" })).toBe("chat_run:turn-42");
    expect(formatTaskHeader({ taskKind: "chat_run", taskId: "unsafe title" })).toBeUndefined();
    expect(TASK_KINDS).toContain("opencode_unattributed");
  });
});
