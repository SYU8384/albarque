import { describe, expect, it } from "vitest";
import { defaultScheduleDay } from "./today-schedule";
import type { TodayCalendarEvent } from "./today-model";
const at = (hour: number, minute = 0) => new Date(2026, 10, 9, hour, minute);
const event = (start: number, end?: number): TodayCalendarEvent => ({
  id: "event", title: "Event", startsAt: at(start).toISOString(),
  endsAt: end === undefined ? undefined : at(end).toISOString(), allDay: false, external: true,
});
describe("defaultScheduleDay", () => {
  it("uses local 7 PM including the exact cutoff", () => {
    expect(defaultScheduleDay([], at(18, 59))).toBe("today");
    expect(defaultScheduleDay([], at(19))).toBe("tomorrow");
  });
  it("retains upcoming, ongoing and overnight events until their end", () => {
    expect(defaultScheduleDay([event(20, 21)], at(19))).toBe("today");
    expect(defaultScheduleDay([event(18, 20)], at(19))).toBe("today");
    expect(defaultScheduleDay([event(18, 20)], at(20))).toBe("tomorrow");
    expect(defaultScheduleDay([event(18, 25)], at(23))).toBe("today");
  });
  it("handles missing/invalid duration without keeping finished events forever", () => {
    expect(defaultScheduleDay([event(20)], at(19))).toBe("today");
    expect(defaultScheduleDay([event(18)], at(19))).toBe("tomorrow");
    expect(defaultScheduleDay([{ ...event(20), endsAt: "invalid" }], at(19))).toBe("today");
    expect(defaultScheduleDay([event(20, 18)], at(19))).toBe("today");
  });
  it("keeps all-day commitments and incomplete/failed source reads on Today", () => {
    expect(defaultScheduleDay([{ ...event(0), allDay: true }], at(23))).toBe("today");
    expect(defaultScheduleDay([], at(20), false)).toBe("today");
  });
});
