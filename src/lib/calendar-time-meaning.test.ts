import { expect, it } from "vitest";
import { calendarBlocksTime, calendarPeriodMarker, calendarSpansWholeDays, withCalendarTimeMeaning } from "./calendar-time-meaning";

it.each(["🏫 Classes held — Labor Thanksgiving Day", "🏖️ Special University Holiday", "❄️ Winter Holidays", "Holiday begins", "Classes begin", "Classes resume", "Semester starts", "冬季休業開始", "暑假开始"])("recognizes an all-day date marker: %s", title => {
  expect(calendarBlocksTime({title, allDay:true})).toBe(false);
});
it.each(["Holiday party", "Winter holiday trip", "First class with Prof Hale", "Conference", "Dentist", "Holiday begins: planning meeting"])("preserves actual or ambiguous commitments: %s", title => {
  expect(calendarBlocksTime({title, allDay:true})).toBe(true);
});
it("uses date-only input, preserves timed classes, and honors explicit availability", () => {
  expect(calendarBlocksTime({title:"Classes begin", startsAt:"2026-11-23"})).toBe(false);
  expect(calendarBlocksTime({title:"Classes begin", allDay:false})).toBe(true);
  expect(calendarBlocksTime({title:"Conference", transparent:true})).toBe(false);
  expect(calendarBlocksTime({title:"Submit abstract", kind:"deadline"})).toBe(false);
  expect(calendarBlocksTime({title:"Winter Holidays", allDay:true, blocksTime:true})).toBe(true);
  expect(calendarBlocksTime({title:"Note", blocksTime:false})).toBe(false);
});
it("treats a marker imported as a timed whole-day span as informational", () => {
  // Some calendars and imports store a holiday period as midnight-to-midnight timed events.
  expect(calendarBlocksTime({title:"❄️ Winter Holidays", allDay:false,
    startsAt:"2026-12-22T00:00:00+09:00", endsAt:"2027-01-06T00:00:00+09:00"})).toBe(false);
  expect(calendarBlocksTime({title:"Special University Holiday",
    startsAt:"2026-12-25T00:00:00+09:00", endsAt:"2026-12-25T23:59:00+09:00"})).toBe(false);
  // A shorter timed entry with a marker title, or a multi-day timed commitment, still reserves time.
  expect(calendarBlocksTime({title:"Classes begin", allDay:false,
    startsAt:"2027-01-07T09:00:00+09:00", endsAt:"2027-01-07T10:30:00+09:00"})).toBe(true);
  expect(calendarBlocksTime({title:"Winter holiday trip", allDay:false,
    startsAt:"2026-12-22T00:00:00+09:00", endsAt:"2027-01-06T00:00:00+09:00"})).toBe(true);
  expect(calendarBlocksTime({title:"Winter Holidays", startsAt:"2026-12-22T00:00:00+09:00", endsAt:"not a date"})).toBe(true);
});
it.each(["📚 First term ends", "📚 Second term begins", "Fall semester ends", "❄️ Winter Holidays (Dec 22 - Jan 5)", "Spring break (Mar 1–Mar 31)", "冬季休業（12/22〜1/5）"])("recognizes real academic calendar titles: %s", title => {
  expect(calendarBlocksTime({title, startsAt:"2026-12-22T00:00:00+09:00", endsAt:"2026-12-23T00:00:00+09:00"})).toBe(false);
});
it.each(["Second term planning meeting", "Winter Holidays party (Dec 23)", "Term ends review (Room 3-801)"])("keeps commitments that only start like a marker: %s", title => {
  expect(calendarBlocksTime({title, startsAt:"2026-12-22T00:00:00+09:00", endsAt:"2026-12-23T00:00:00+09:00"})).toBe(true);
});
it("reads a timed local midnight-to-midnight entry as all day", () => {
  const at = (day: number, hour = 0) => new Date(2026, 10, day, hour).toISOString();
  expect(calendarSpansWholeDays(at(21), at(22))).toBe(true);
  expect(calendarSpansWholeDays(at(22), at(37))).toBe(true);
  expect(calendarSpansWholeDays(at(21), at(21, 23))).toBe(false);
  expect(calendarSpansWholeDays(at(21, 9), at(22, 9))).toBe(false);
  expect(calendarSpansWholeDays(at(21))).toBe(false);
});
it("labels period markers for the model and keeps commitments unlabeled", () => {
  const span = { startsAt: "2026-11-21T00:00:00+09:00", endsAt: "2026-11-22T00:00:00+09:00" };
  expect(withCalendarTimeMeaning({ title: "📚 First term ends", ...span })).toMatchObject({ blocksTime: false, periodMarker: true });
  expect(withCalendarTimeMeaning({ title: "❄️ Winter Holidays (Dec 22 - Jan 5)", allDay: true, startsAt: "2026-12-22" })).toMatchObject({ blocksTime: false, periodMarker: true });
  expect(withCalendarTimeMeaning({ title: "Hale Seminar", startsAt: "2026-11-23T15:05:00+09:00", endsAt: "2026-11-23T16:45:00+09:00" })).toEqual(expect.objectContaining({ blocksTime: true }));
  expect(withCalendarTimeMeaning({ title: "Hale Seminar", startsAt: "2026-11-23T15:05:00+09:00" })).not.toHaveProperty("periodMarker");
  expect(withCalendarTimeMeaning({ title: "Submit abstract", kind: "deadline", allDay: true })).not.toHaveProperty("periodMarker");
  expect(calendarPeriodMarker({ title: "Classes begin", startsAt: "2027-01-07T09:00:00+09:00", endsAt: "2027-01-07T10:30:00+09:00" })).toBe(false);
});
