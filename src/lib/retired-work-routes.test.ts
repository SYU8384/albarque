import { describe, expect, it } from "vitest";
import { retiredWorkDestination } from "./retired-work-routes";

describe("retired Work routes", () => {
  it.each([
    "",
    "view=projects",
    "view=opportunities",
    "view=tasks",
    "legacy=1",
    "view=projects&legacy=1",
  ])("retires %s", (query) => {
    expect(retiredWorkDestination(query)).toBe("/projects");
  });
  it("drops the retired task selection", () => {
    expect(retiredWorkDestination("view=tasks&taskId=task-1&legacy=1")).toBe(
      "/projects",
    );
  });
  it("keeps Notes in Knowledge", () => {
    expect(retiredWorkDestination("view=notes&legacy=1")).toBe(
      "/knowledge?view=notes",
    );
  });
  it("retains Calendar selection while removing retired controls", () => {
    expect(
      retiredWorkDestination(
        "view=calendar&legacy=1&date=2026-10-23&itemId=event-1&calendarView=week",
      ),
    ).toBe("/calendar?date=2026-10-23&itemId=event-1&calendarView=week");
  });
});
