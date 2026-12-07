import { describe, expect, it } from "vitest";
import {
  applyWorkspaceMutationResult,
  legacyActionToMutationDraft,
  saveCalendarItemCommand,
  saveContactCommand,
  saveOpportunityCommand,
  savePlanCommand,
  saveTaskCommand,
  patchTaskCommand,
  withWorkspaceMutationId
} from "./workspace-mutations";
import { initialWorkspace } from "./sample-workspace";

describe("workspace mutation commands", () => {
  it("builds compact apply commands for contact creates and updates", () => {
    const contact = {
      label: "Aki Studio",
      kind: "client" as const,
      email: "aki@example.com",
      organization: "Aki Studio",
      status: "lead" as const,
      notes: "Interested in a workshop."
    };

    expect(saveContactCommand(contact)).toEqual({
      action: "apply",
      mutation: {
        kind: "create_contact",
        contact
      }
    });
    expect(saveContactCommand(contact, "contact-1")).toEqual({
      action: "apply",
      mutation: {
        kind: "update_contact",
        contactId: "contact-1",
        patch: contact
      }
    });
  });

  it("builds compact apply commands for workspace objects", () => {
    expect(saveOpportunityCommand({
      title: "Spring workshop",
      kind: "booking",
      contactId: "contact-1",
      status: "open",
      valueLabel: "$2,000",
      deadlineAt: "2026-06-15",
      notes: "Needs quote."
    })).toMatchObject({
      action: "apply",
      mutation: { kind: "create_opportunity" }
    });
    expect(saveTaskCommand({ title: "Send quote", status: "open", sourceType: "opportunity", sourceId: "opportunity-1" })).toEqual({
      action: "apply",
      mutation: {
        kind: "create_task",
        task: { title: "Send quote", status: "open", sourceType: "opportunity", sourceId: "opportunity-1" }
      }
    });
    expect(saveCalendarItemCommand({
      title: "Workshop call",
      kind: "call",
      startsAt: "2026-06-10T10:00:00.000Z",
      endsAt: undefined,
      sourceType: "opportunity",
      sourceId: "opportunity-1"
    }, "calendar-1")).toMatchObject({
      action: "apply",
      mutation: { kind: "update_calendar_item", calendarItemId: "calendar-1" }
    });
    expect(savePlanCommand({ title: "Weekly plan", kind: "weekly_priorities", status: "active", goalIds: ["book_clients"], summary: "Focus." }, "plan-1")).toMatchObject({
      action: "apply",
      mutation: { kind: "update_plan", planId: "plan-1" }
    });
  });

  it("assigns ids to mutation drafts at the application boundary", () => {
    expect(withWorkspaceMutationId({ kind: "create_task", task: { title: "Send quote", status: "open" } }, "direct-1")).toEqual({
      id: "direct-1",
      kind: "create_task",
      task: {
        title: "Send quote",
        status: "open"
      }
    });
  });

  it("keeps legacy direct actions convertible to mutation drafts", () => {
    expect(legacyActionToMutationDraft({
      action: "update_task",
      taskId: "task-1",
      patch: {
        status: "done"
      }
    })).toEqual({
      kind: "update_task",
      taskId: "task-1",
      patch: {
        status: "done"
      }
    });
  });

  it("applies a compact mutation result with the server-generated object id", () => {
    const result = applyWorkspaceMutationResult(
      { ...initialWorkspace, tasks: [], pendingMutations: [] },
      saveTaskCommand({ title: "Send quote", status: "open" }),
      {
        appliedRefs: [{
          mutationId: "direct-1",
          kind: "create_task",
          operation: "insert",
          objectType: "task",
          objectId: "server-task-1",
          table: "workspace_tasks"
        }]
      }
    );

    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).toMatchObject({ id: "server-task-1", title: "Send quote", status: "open" });
  });

  it("clears completion timestamps when reopening a to-do", () => {
    const result = applyWorkspaceMutationResult(
      { ...initialWorkspace, tasks: [{
        id: "done-task", title: "Completed work", status: "done",
        completedAt: "2026-11-01T10:00:00Z", updatedAt: "2026-11-01T10:00:00Z",
      }] },
      patchTaskCommand("done-task", { status: "open", completedAt: null }),
      { appliedRefs: [] },
    );
    expect(result.tasks[0].status).toBe("open");
    expect(result.tasks[0]).not.toHaveProperty("completedAt");
  });

  it("clears a contact follow-up in the local projection", () => {
    const result = applyWorkspaceMutationResult(
      { ...initialWorkspace, contacts: [{ id: "contact-1", label: "Clara", kind: "other", status: "active", notes: "", nextFollowUpAt: "2026-11-14T12:00:00.000Z", updatedAt: "2026-11-01" }], pendingMutations: [] },
      { action: "apply", mutation: { kind: "update_contact", contactId: "contact-1", patch: { nextFollowUpAt: null } } },
      { appliedRefs: [] },
    );
    expect(result.contacts[0].nextFollowUpAt).toBeUndefined();
  });

  it("resolves a reviewed tag decision without changing contact records in the local projection", () => {
    const contacts = [{ id: "contact-1", label: "Clara", kind: "other" as const, status: "active" as const, notes: "", updatedAt: "2026-11-09" }];
    const result = applyWorkspaceMutationResult(
      { ...initialWorkspace, contacts, pendingMutations: [] },
      { action: "apply", mutation: { kind: "add_contact_tag", contactTag: { contactId: "contact-1", tagId: "tag", tagLabel: "Professor", sourceMessageId: "mail" } } },
      { appliedRefs: [] },
    );
    expect(result.contacts).toBe(contacts);
    expect(result.pendingMutations).toEqual([]);
  });

  it("removes a rejected pending mutation without replacing the workspace", () => {
    const pending = withWorkspaceMutationId({ kind: "create_task", task: { title: "Later", status: "open" } }, "pending-1");
    const result = applyWorkspaceMutationResult(
      { ...initialWorkspace, pendingMutations: [pending] },
      { action: "reject", mutationId: pending.id },
      { appliedRefs: [] }
    );

    expect(result.pendingMutations).toEqual([]);
  });
});

it("keeps a direct manual note user-owned and working before and after reload", () => {
  const workspace=applyWorkspaceMutationResult({...initialWorkspace,notes:[],pendingMutations:[]},
    {action:"apply",mutation:{kind:"create_note",title:"Manual memo",folderPath:"Notes",noteType:"user",bodyMd:"Authored by me"}},
    {appliedRefs:[{mutationId:"manual",kind:"create_note",table:"notes",objectType:"note",objectId:"saved-note",operation:"insert"}]});
  expect(workspace.notes[0]).toMatchObject({id:"saved-note",trustState:"working",frontmatter:{owner:"user",trustState:"working"},tags:[]});
});