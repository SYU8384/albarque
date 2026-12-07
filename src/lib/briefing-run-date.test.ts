import { describe, expect, it } from "vitest";
import { briefingRunDate } from "./briefing-run-date";

describe("briefing run dates", () => {
  it("uses the routine's calendar day across midnight", () => {
    const now = new Date("2026-10-17T15:10:00Z"); // Oct 18 in Tokyo
    expect(briefingRunDate("2026-10-17T15:00:00Z", "en", "Asia/Tokyo", now).label).toMatch(/^Today/);
    expect(briefingRunDate("2026-10-17T14:59:00Z", "en", "Asia/Tokyo", now).label).toMatch(/^Yesterday/);
    expect(briefingRunDate("2026-10-17T15:00:00Z", "zh-CN", "Asia/Tokyo", now).label).toMatch(/^今天/);
    expect(briefingRunDate("2026-10-16T14:59:00Z", "en", "Asia/Tokyo", now).label).toContain("2026");
  });
  it("handles a 25-hour DST day using calendar dates", () => {
    expect(briefingRunDate("2026-11-01T04:30:00Z", "en", "America/New_York", new Date("2026-11-02T05:15:00Z")).label).toMatch(/^Yesterday/);
  });
  it("keeps missing dates explicit and supports invalid legacy zones", () => {
    expect(briefingRunDate("", "en", "Asia/Tokyo").label).toBe("Date unavailable");
    expect(briefingRunDate("bad", "zh-CN", "Asia/Tokyo").label).toBe("日期不可用");
    expect(() => briefingRunDate("2026-10-17T00:00:00Z", "en", "bad-zone")).not.toThrow();
  });
});
