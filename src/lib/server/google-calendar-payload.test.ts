import { expect, it } from "vitest";
import { googleCalendarPayload, type CalendarSyncItem } from "./google-calendar-payload";
const item: CalendarSyncItem = { id: "event", title: "Meeting", kind: "deadline", starts_at: "2026-12-31", ends_at: "2026-12-31", all_day: true, location: "Studio", notes: "Prepare", color_id: null, reminder_minutes: 0, external_event_id: null };
it("maps inclusive all-day dates, zero-minute reminders and deadline visibility", () => {
  expect(googleCalendarPayload(item, "9")).toMatchObject({ start: { date: "2026-12-31" }, end: { date: "2027-01-01" }, transparency: "transparent", reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] } });
});
it("serializes explicit clears when replacing previously populated fields", () => {
  const payload = JSON.parse(JSON.stringify(googleCalendarPayload({ ...item, kind: "event", notes: "", location: null, reminder_minutes: null }, "3")));
  expect(payload).toMatchObject({ description: "", location: "", transparency: "opaque", reminders: { useDefault: false, overrides: [] } });
});
