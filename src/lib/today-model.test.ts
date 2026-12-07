import { describe, expect, it } from "vitest";
import {
  selectTodayCalendarEvents,
  selectTodayProjectAttention,
  selectTodayProjectEvents,
  selectTodayRelationshipFollowUps,
  selectTodayProposals,
  selectTodayUpdates,
  todayCalendarHref,
  todayInboxHref,
  type TodayProject,
} from "./today-model";
import type {
  ChatMessage,
  ReviewPacketSummary,
  WorkspaceCalendarItem,
  WorkspaceContact,
} from "./types";

const now = new Date(2026, 10, 5, 10, 0, 0);

function calendarItem(id: string, overrides: Partial<WorkspaceCalendarItem> = {}): WorkspaceCalendarItem {
  return {
    id,
    title: id,
    kind: "other",
    startsAt: new Date(2026, 10, 5, 12).toISOString(),
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function packet(id: string, kind = "create_task"): ReviewPacketSummary {
  return {
    id,
    title: id,
    summary: "Summary",
    reason: "Reason",
    status: "pending",
    updatedAt: "2026-11-05T09:00:00.000Z",
    mutations: [{ id: `mutation-${id}`, kind }],
    selectedMutationIds: [],
    dependencies: [],
    canApproveSelected: true,
  };
}

function project(id: string, overrides: Partial<TodayProject> = {}): TodayProject {
  return {
    id,
    title: id,
    kind: "other",
    status: "active",
    goalIds: [],
    summary: "",
    handoff: null,
    milestones: [],
    updatedAt: "2026-11-05T09:00:00.000Z",
    ...overrides,
  };
}

describe("Global Today model", () => {
  it("shows only today's calendar events and removes both kinds of Google duplicates", () => {
    const events = selectTodayCalendarEvents(
      [
        calendarItem("Local noon"),
        calendarItem("Yesterday", { startsAt: new Date(2026, 10, 4, 12).toISOString() }),
        calendarItem("Local duplicate", { externalEventId: "google-duplicate", startsAt: new Date(2026, 10, 5, 13).toISOString() }),
        calendarItem("All day", { startsAt: "2026-11-05", allDay: true }),
      ],
      [
        { id: "google-duplicate", title: "Duplicate", startsAt: new Date(2026, 10, 5, 8).toISOString(), allDay: false, albarqueEvent: false },
        { id: "open-manager-copy", title: "Copy", startsAt: new Date(2026, 10, 5, 8).toISOString(), allDay: false, albarqueEvent: true },
        { id: "google-morning", title: "Google morning", startsAt: new Date(2026, 10, 5, 9).toISOString(), allDay: false, albarqueEvent: false },
        { id: "tomorrow", title: "Tomorrow", startsAt: new Date(2026, 10, 6, 9).toISOString(), allDay: false, albarqueEvent: false },
      ],
      now,
    );

    expect(events.map((event) => event.title)).toEqual(["All day", "Google morning", "Local noon", "Local duplicate"]);
  });

  it("adds only today's active relationship follow-ups with direct profile links", () => {
    const contact = (id: string, nextFollowUpAt?: string, status: WorkspaceContact["status"] = "active"): WorkspaceContact => ({
      id, label: id, kind: "other", entityType: "person", status, notes: "", nextFollowUpAt, updatedAt: "2026-11-01",
    });
    const events = selectTodayRelationshipFollowUps([
      contact("today", "2026-11-05T12:00:00.000Z"),
      contact("tomorrow", "2026-11-06T12:00:00.000Z"),
      contact("archived", "2026-11-05T12:00:00.000Z", "archived"),
      contact("unscheduled"),
    ], now);
    expect(events).toEqual([{
      id: "relationship-follow-up:today",
      title: "Follow up: today",
      startsAt: "2026-11-05",
      allDay: true,
      external: false,
      href: "/relationships/today",
    }]);
    expect(todayCalendarHref(events[0])).toBe("/relationships/today");
  });

  it("keeps an overdue follow-up on today when asked, but never a future one", () => {
    const contact = (id: string, nextFollowUpAt: string, status: WorkspaceContact["status"] = "active"): WorkspaceContact => ({
      id, label: id, kind: "other", entityType: "person", status, notes: "", nextFollowUpAt, updatedAt: "2026-11-01",
    });
    const contacts = [
      contact("overdue", "2026-11-02T12:00:00.000Z"), contact("today", "2026-11-05T12:00:00.000Z"),
      contact("tomorrow", "2026-11-06T12:00:00.000Z"), contact("archived-overdue", "2026-11-02T12:00:00.000Z", "archived"),
    ];
    const format = (value: WorkspaceContact) => value.label;
    expect(selectTodayRelationshipFollowUps(contacts, now, format).map(event => event.id)).toEqual(["relationship-follow-up:today"]);
    expect(selectTodayRelationshipFollowUps(contacts, now, format, { includeOverdue: true }).map(event => event.id))
      .toEqual(["relationship-follow-up:overdue", "relationship-follow-up:today"]);
  });

  it("builds exact Inbox and Calendar destinations", () => {
    expect(todayInboxHref("mail 1")).toBe("/inbox?workflow=suggestions&message=mail+1");
    expect(todayCalendarHref({ id: "event 1", title: "Local", startsAt: "2026-11-05T10:00:00Z", allDay: false, external: false })).toBe("/calendar?itemId=event+1&date=2026-11-05T10%3A00%3A00Z");
    expect(todayCalendarHref({ id: "google:event 1", title: "Google", startsAt: "2026-11-05T10:00:00Z", allDay: false, external: true })).toBe("/calendar?googleEvent=event+1&date=2026-11-05T10%3A00%3A00Z");
  });

  it("retains all pending Proposals including task-only packets, and sorts newest first", () => {
    const pending = packet("pending", "create_contact");
    const legacyTask = packet("legacy-task");
    const approved = { ...packet("approved"), status: "approved" as const };
    const newer = { ...packet("newer", "create_contact"), updatedAt: "2026-11-05T10:00:00.000Z" };
    expect(selectTodayProposals([pending, legacyTask, approved, newer]).map((item) => item.id)).toEqual(["newer", "pending", "legacy-task"]);
  });

  it("selects actionable Project handoffs and overdue obligations", () => {
    const items = selectTodayProjectAttention([
      project("linked-task-project", {
        nextActionTaskId: "visible-task",
        handoff: { state: "your_turn", status: "Act now", nextStep: "Use the task", sourceIds: ["mail-1"] },
      }),
      project("review-project", {
        handoff: { state: "needs_review", status: "Clarify the next step", nextStep: null, sourceIds: ["mail-1"] },
      }),
      project("waiting-project", {
        handoff: { state: "waiting", status: "Wait for review", nextStep: "Wait", sourceIds: ["mail-1"] },
      }),
      project("paused-project", {
        status: "paused",
        handoff: { state: "your_turn", status: "Do not show", nextStep: null, sourceIds: ["mail-1"] },
      }),
      project("overdue-target", { targetAt: "2026-11-04" }),
      project("overdue-milestone", {
        milestones: [{ id: "milestone-1", projectId: "overdue-milestone", title: "Submit budget", status: "open", dueAt: "2026-11-04", sortOrder: 0, updatedAt: "2026-11-01T00:00:00Z" }],
      }),
    ], now);

    expect(items.map((item) => item.id)).toEqual(["linked-task-project", "review-project", "overdue-target", "overdue-milestone"]);
    expect(items.map((item) => item.reason)).toEqual(["handoff", "handoff", "target", "milestone"]);
    expect(items.every((item) => item.href === `/projects?project=${item.id}`)).toBe(true);
  });

  it("adds current Project targets and open milestones as source-linked schedule rows", () => {
    const events = selectTodayProjectEvents([
      project("target-today", { targetAt: "2026-11-05" }),
      project("target-tomorrow", { targetAt: "2026-11-06" }),
      project("milestone-today", {
        milestones: [
          { id: "open-milestone", projectId: "milestone-today", title: "Open milestone", status: "open", dueAt: "2026-11-05", sortOrder: 0, updatedAt: "2026-11-01T00:00:00Z" },
          { id: "done-milestone", projectId: "milestone-today", title: "Done milestone", status: "done", dueAt: "2026-11-05", sortOrder: 1, updatedAt: "2026-11-01T00:00:00Z" },
        ],
      }),
      project("archived-target", { status: "archived", targetAt: "2026-11-05" }),
    ], [], now);

    expect(events.map((event) => event.title)).toEqual(["Open milestone", "target-today"]);
    expect(events.every((event) => event.href?.startsWith("/projects?project="))).toBe(true);
    expect(selectTodayProjectEvents([
      project("target-today", { targetAt: "2026-11-05" }),
    ], [calendarItem("Existing project event", { sourceType: "plan", sourceId: "target-today" })], now)).toEqual([]);
  });

  it("uses exact timestamps for overdue checks and keeps timestamp deadlines on one local day", () => {
    const timedTarget = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9).toISOString();
    const items = selectTodayProjectAttention([
      project("timed-target", { targetAt: timedTarget }),
      project("date-only-today", { targetAt: "2026-11-05" }),
      project("timed-milestone", {
        milestones: [{ id: "timed", projectId: "timed-milestone", title: "Timed milestone", status: "open", dueAt: timedTarget, sortOrder: 0, updatedAt: "2026-11-01T00:00:00Z" }],
      }),
    ], now);
    expect(items.map((item) => item.id)).toEqual(["timed-target", "timed-milestone"]);

    expect(selectTodayProjectEvents([
      project("previous-day-timestamp", { targetAt: new Date(2026, 10, 4, 12).toISOString() }),
    ], [], now)).toEqual([]);
  });

  it("does not let an unrelated Project-linked meeting suppress a different target occurrence", () => {
    const events = selectTodayProjectEvents([
      project("target-today", { targetAt: "2026-11-05" }),
    ], [calendarItem("Future project meeting", { sourceType: "plan", sourceId: "target-today", startsAt: "2026-11-20T10:00:00Z" })], now);
    expect(events).toHaveLength(1);
  });

  it("selects unread, non-dismissed Updates without changing their read state", () => {
    const messages: ChatMessage[] = [
      {
        id: "connected-unread",
        role: "assistant",
        body: "",
        createdAt: "2026-11-05T09:00:00.000Z",
        updateFinding: { id: "finding-1", summary: "Connected summary", significance: "Why it matters", nextStep: "Review it", urgent: false, sources: [] },
      },
      {
        id: "legacy-unread",
        role: "assistant",
        body: "",
        createdAt: "2026-11-05T08:00:00.000Z",
        proactive: {
          eventId: "event-1",
          sourceMessageId: "mail-1",
          sender: "Sender",
          receivedAt: "2026-11-05T07:00:00.000Z",
          highlight: { kind: "attention", summary: "Legacy summary", significance: "Important", nextStep: "Reply", replyAppropriate: true, evidence: [] },
        },
      },
      {
        id: "dismissed",
        role: "assistant",
        body: "",
        createdAt: "2026-11-05T08:30:00.000Z",
        updateFinding: { id: "finding-2", summary: "Dismissed", significance: "", nextStep: "", urgent: false, dismissed: true, sources: [] },
      },
      {
        id: "read",
        role: "assistant",
        body: "",
        createdAt: "2026-11-04T08:30:00.000Z",
        updateFinding: { id: "finding-3", summary: "Already read", significance: "", nextStep: "", urgent: false, sources: [] },
      },
    ];

    expect(selectTodayUpdates(messages, "2026-11-05T00:00:00.000Z", []).map((item) => item.id)).toEqual(["connected-unread", "legacy-unread"]);
    expect(selectTodayUpdates(messages, "2026-11-05T00:00:00.000Z", ["event-1"]).map((item) => item.id)).toEqual(["connected-unread"]);
    expect(selectTodayUpdates(messages, "2026-11-05T00:00:00.000Z", [])[0].href).toBe("/updates?message=connected-unread");
  });
});
