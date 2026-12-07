import { afterEach, describe, expect, it, vi } from "vitest";
import { isSnoozed, snoozeChoiceTime, snoozeCustomTime, snoozePresetTime, snoozeReturnLabel, validSnoozeUntil, SNOOZE_MAX_MS } from "./snooze";

// Local times; the test process runs in the machine's zone, so build dates from local parts.
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);

describe("snooze presets", () => {
  it("rounds later today to the nearest hour three hours ahead", () => {
    expect(snoozePresetTime("later_today", local(2026, 12, 5, 10, 20))).toBe(local(2026, 12, 5, 13).toISOString());
    expect(snoozePresetTime("later_today", local(2026, 12, 5, 10, 40))).toBe(local(2026, 12, 5, 14).toISOString());
  });
  it("uses 09:00 tomorrow", () => {
    expect(snoozePresetTime("tomorrow", local(2026, 12, 31, 22))).toBe(local(2027, 1, 1, 9).toISOString());
  });
  it("uses the next Monday at 09:00, a week ahead on a Monday", () => {
    expect(snoozePresetTime("next_monday", local(2026, 12, 5, 12))).toBe(local(2026, 12, 7, 9).toISOString()); // Saturday
    expect(snoozePresetTime("next_monday", local(2026, 12, 7, 8))).toBe(local(2026, 12, 14, 9).toISOString()); // Monday
    expect(snoozePresetTime("next_monday", local(2026, 12, 6, 23))).toBe(local(2026, 12, 7, 9).toISOString()); // Sunday
  });
});

describe("snooze validation", () => {
  const now = local(2026, 12, 5, 12);
  it("accepts only future times within a year", () => {
    expect(validSnoozeUntil(new Date(now.getTime() + 60_000).toISOString(), now.getTime())).toBeTruthy();
    expect(validSnoozeUntil(now.toISOString(), now.getTime())).toBeNull();
    expect(validSnoozeUntil(new Date(now.getTime() + SNOOZE_MAX_MS + 1).toISOString(), now.getTime())).toBeNull();
    for (const bad of [undefined, null, 12, "", "not a date"]) expect(validSnoozeUntil(bad, now.getTime())).toBeNull();
  });
  it("reads custom datetime-local values and rejects past custom choices", () => {
    expect(snoozeCustomTime("")).toBeNull();
    expect(snoozeCustomTime("2026-12-06T08:30")).toBe(local(2026, 12, 6, 8, 30).toISOString());
    expect(snoozeChoiceTime("custom", "2026-12-04T08:30", now)).toBeNull();
    expect(snoozeChoiceTime("custom", "2026-12-06T08:30", now)).toBe(local(2026, 12, 6, 8, 30).toISOString());
    expect(snoozeChoiceTime("tomorrow", "", now)).toBe(local(2026, 12, 6, 9).toISOString());
  });
  it("treats only future times as snoozed", () => {
    expect(isSnoozed(undefined)).toBe(false);
    expect(isSnoozed(new Date(Date.now() + 60_000).toISOString())).toBe(true);
    expect(isSnoozed(new Date(Date.now() - 60_000).toISOString())).toBe(false);
  });
});

describe("return label", () => {
  afterEach(() => vi.useRealTimers());
  const now = local(2026, 12, 5, 12);
  it("shows a time today, a weekday this week and a date later", () => {
    expect(snoozeReturnLabel(local(2026, 12, 5, 15).toISOString(), "en-GB", now)).toBe("15:00");
    expect(snoozeReturnLabel(local(2026, 12, 7, 9).toISOString(), "en-GB", now)).toBe("Mon 09:00");
    expect(snoozeReturnLabel(local(2027, 1, 20, 9).toISOString(), "en-GB", now)).toBe("20 Jan 09:00");
    expect(snoozeReturnLabel("nonsense", "en-GB", now)).toBe("");
  });
});
