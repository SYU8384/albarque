import { describe, it, expect } from "vitest";
import {
  approvalSnoozeTime,
  approvalUrgency,
  type ApprovalItem,
} from "./approval-inbox";
describe("approval review presentation", () => {
  it("explains urgency from deadlines before priority", () => {
    const now = Date.parse("2026-09-23T12:00:00Z");
    expect(
      approvalUrgency(
        { due_at: "2026-09-22", priority: "low" } as ApprovalItem,
        now,
      ),
    ).toBe("Overdue");
    expect(
      approvalUrgency(
        { due_at: "2026-09-24", priority: "high" } as ApprovalItem,
        now,
      ),
    ).toBe("Due soon");
    expect(
      approvalUrgency({ due_at: null, priority: "high" } as ApprovalItem, now),
    ).toBe("High priority");
  });
  it("snoozes to local 9 AM and preserves calendar day arithmetic", () => {
    const now = new Date(2026, 8, 23, 23, 40);
    const next = new Date(approvalSnoozeTime("tomorrow", now));
    expect(next.getDate()).toBe(24);
    expect(next.getHours()).toBe(9);
    expect(new Date(approvalSnoozeTime("week", now)).getDate()).toBe(30);
  });
});
