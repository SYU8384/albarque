import { describe, expect, it } from "vitest";
import { mutationDisplay, mutationGroupLabel } from "./review-mutation-display";

describe("mutationGroupLabel", () => {
  it("puts notes and knowledge-related changes in an explicit section", () => {
    expect(mutationGroupLabel("create_note")).toBe("Notes & knowledge");
    expect(mutationGroupLabel("update_folder")).toBe("Notes & knowledge");
    expect(mutationGroupLabel("create_memory_entry")).toBe("Notes & knowledge");
  });

  it("keeps Other as a fallback for genuinely unknown mutation types", () => {
    expect(mutationGroupLabel("future_unknown_type")).toBe("Other");
  });
});

describe("mutationDisplay", () => {
  it("uses the actual calendar item title instead of repeating the action", () => {
    const display = mutationDisplay({
      id: "calendar-1",
      kind: "create_calendar_item",
      calendarItem: { title: "Payment due - Circu terms" },
    } as never);

    expect(display).toMatchObject({
      action: "Create calendar item",
      title: "Payment due - Circu terms",
    });
  });

  it("uses the proposed relationship label instead of repeating the action", () => {
    const display = mutationDisplay({
      id: "relationship-1",
      kind: "create_contact",
      contact: { label: "Y. Cutang" },
    } as never);

    expect(display).toMatchObject({
      action: "Create relationship",
      title: "Y. Cutang",
    });
  });

  it("keeps incomplete legacy mutations understandable without duplicating their action", () => {
    const display = mutationDisplay({
      id: "calendar-legacy",
      kind: "create_calendar_item",
      calendarItem: {},
    } as never);

    expect(display.title).toBe("Calendar item");
  });
});
