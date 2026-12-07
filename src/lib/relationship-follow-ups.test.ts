import { describe, expect, it } from "vitest";
import { isRelationshipFollowUpDue, relationshipFollowUpDate, relationshipFollowUpStorageValue } from "./relationship-follow-ups";

describe("relationship follow-up dates", () => {
  it("reads the calendar date from saved timestamps and rejects invalid dates", () => {
    expect(relationshipFollowUpDate("2026-11-14T12:00:00.000Z")).toBe("2026-11-14");
    expect(relationshipFollowUpDate("2026-02-30")).toBeNull();
    expect(relationshipFollowUpDate("not-a-date")).toBeNull();
    expect(relationshipFollowUpDate(null)).toBeNull();
  });

  it("stores date-only intent at a timezone-stable instant", () => {
    expect(relationshipFollowUpStorageValue("2026-11-14")).toBe("2026-11-14T12:00:00.000Z");
    expect(() => relationshipFollowUpStorageValue("2026-11-14T18:00:00Z")).toThrow("Invalid follow-up date.");
  });

  it("marks past and today dates due in the user's local day", () => {
    const now = new Date(2026, 10, 8, 23, 30);
    expect(isRelationshipFollowUpDue("2026-11-07T12:00:00.000Z", now)).toBe(true);
    expect(isRelationshipFollowUpDue("2026-11-08T12:00:00.000Z", now)).toBe(true);
    expect(isRelationshipFollowUpDue("2026-11-09T12:00:00.000Z", now)).toBe(false);
  });
});
