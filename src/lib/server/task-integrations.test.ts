import { describe, expect, it } from "vitest";
import { buildTaskCalendarProjections, effectiveTaskDeadline, toCivilDateString, type TaskRow } from "./task-integrations";

function taskRow(overrides: Partial<TaskRow>): TaskRow {
  return {
    id: "task-1",
    title: "Send contract",
    status: "open",
    due_at: null,
    deadline_at: null,
    deadline_date: null,
    scheduled_start_at: null,
    scheduled_end_at: null,
    category_key: "work",
    calendar_item_id: null,
    google_task_id: null,
    ...overrides
  };
}

describe("task calendar projections", () => {
  it("creates an all-day transparent deadline marker from a canonical date-only deadline", () => {
    expect(buildTaskCalendarProjections(taskRow({ deadline_date: "2026-09-10" }))).toEqual([{
      kind: "deadline",
      title: "Deadline: Send contract",
      startsAt: "2026-09-10T00:00:00.000Z",
      endsAt: null,
      allDay: true,
      colorId: "9"
    }]);
  });

  it("keeps a timed deadline separate from reserved working time", () => {
    expect(buildTaskCalendarProjections(taskRow({
      title: "Prepare presentation",
      deadline_date: "2026-09-11",
      deadline_at: "2026-09-10T16:00:00.000Z",
      scheduled_start_at: "2026-09-09T09:00:00.000Z",
      scheduled_end_at: "2026-09-09T10:30:00.000Z",
      category_key: "health"
    }))).toEqual([
      {
        kind: "deadline",
        title: "Deadline: Prepare presentation",
        startsAt: "2026-09-10T16:00:00.000Z",
        endsAt: "2026-09-10T16:15:00.000Z",
        allDay: false,
        colorId: "10"
      },
      {
        kind: "reservation",
        title: "Prepare presentation",
        startsAt: "2026-09-09T09:00:00.000Z",
        endsAt: "2026-09-09T10:30:00.000Z",
        allDay: false,
        colorId: "10"
      }
    ]);
  });

  it("renders nothing for an undated task", () => {
    expect(buildTaskCalendarProjections(taskRow({}))).toEqual([]);
  });

  it("resolves editable category colors over the defaults", () => {
    expect(buildTaskCalendarProjections(taskRow({ deadline_date: "2026-09-10" }), { work: "4" })[0]?.colorId).toBe("4");
  });
});

describe("effectiveTaskDeadline", () => {
  it("prefers the canonical deadline date over legacy timestamps", () => {
    expect(effectiveTaskDeadline({
      deadline_date: "2026-09-10",
      deadline_at: "2026-09-10T07:00:00.000Z",
      due_at: "2025-01-01T00:00:00.000Z"
    })).toEqual({ date: "2026-09-10", at: "2026-09-10T07:00:00.000Z" });
  });

  it("derives the civil date from the legacy due timestamp in this computer's time zone", () => {
    // Midday UTC is the same date from Honolulu to Kiritimati.
    expect(effectiveTaskDeadline({ deadline_date: null, deadline_at: null, due_at: "2026-09-10T12:00:00.000Z" }))
      .toEqual({ date: "2026-09-10", at: null });
  });

  it("returns no deadline for undated tasks", () => {
    expect(effectiveTaskDeadline({ deadline_date: null, deadline_at: null, due_at: null }))
      .toEqual({ date: null, at: null });
  });
});

describe("toCivilDateString", () => {
  it("keeps the calendar date of the given zone across the UTC boundary", () => {
    expect(toCivilDateString("2026-09-10T15:00:00.000Z", "Asia/Tokyo")).toBe("2026-09-11");
    expect(toCivilDateString("2026-09-10T14:59:59.000Z", "Asia/Tokyo")).toBe("2026-09-10");
    expect(toCivilDateString("2026-09-11T03:00:00.000Z", "America/Los_Angeles")).toBe("2026-09-10");
  });
});
