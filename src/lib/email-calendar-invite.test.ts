import { describe, expect, it } from "vitest";
import {
  allDayLastDate,
  formatInviteWhen,
  inviteResponse,
  isCalendarAttachment,
  knownTimeZone,
  organizerZoneDiffers,
  parseInviteRecurrence,
  safeConferenceUrl,
} from "./email-calendar-invite";

describe("invite card model", () => {
  it("recognises calendar files by type or name", () => {
    expect(isCalendarAttachment({ contentType: "text/calendar; method=REQUEST", filename: "invite" })).toBe(true);
    expect(isCalendarAttachment({ contentType: "application/octet-stream", filename: "Invite.ICS" })).toBe(true);
    expect(isCalendarAttachment({ contentType: "application/pdf", filename: "agenda.pdf" })).toBe(false);
  });

  it("maps PARTSTAT to a response, treating unknown values as unanswered", () => {
    expect(inviteResponse("accepted")).toBe("accepted");
    expect(inviteResponse("TENTATIVE")).toBe("tentative");
    expect(inviteResponse("DECLINED")).toBe("declined");
    expect(inviteResponse("NEEDS-ACTION")).toBe("needs_action");
    expect(inviteResponse("X-WHATEVER")).toBe("needs_action");
    expect(inviteResponse(null)).toBe("needs_action");
  });

  it("reads the recurrence rules it can say exactly", () => {
    expect(parseInviteRecurrence("FREQ=WEEKLY;BYDAY=TH,TU;WKST=MO")).toEqual({
      frequency: "weekly", interval: 1, weekdays: [2, 4], count: null, until: null,
    });
    expect(parseInviteRecurrence("RRULE:FREQ=DAILY;INTERVAL=2;COUNT=5")).toMatchObject({ frequency: "daily", interval: 2, count: 5 });
    expect(parseInviteRecurrence("FREQ=MONTHLY;BYMONTHDAY=3;UNTIL=20270301T000000Z")).toMatchObject({ frequency: "monthly", until: "2027-03-01" });
    expect(parseInviteRecurrence("FREQ=WEEKLY;BYDAY=SU,MO")?.weekdays).toEqual([1, 0]);
  });

  it("refuses rules it would describe wrongly", () => {
    expect(parseInviteRecurrence("FREQ=MONTHLY;BYDAY=2TU")).toBeNull();
    expect(parseInviteRecurrence("FREQ=HOURLY")).toBeNull();
    expect(parseInviteRecurrence("FREQ=WEEKLY;BYSETPOS=-1;BYDAY=FR")).toBeNull();
    expect(parseInviteRecurrence("FREQ=DAILY;INTERVAL=0")).toBeNull();
    expect(parseInviteRecurrence(null)).toBeNull();
  });

  it("treats the all-day end date as exclusive", () => {
    expect(allDayLastDate("2026-12-24T00:00:00.000Z", "2026-12-25T00:00:00.000Z")).toBe("2026-12-24");
    expect(allDayLastDate("2026-12-24T00:00:00.000Z", "2026-12-27T00:00:00.000Z")).toBe("2026-12-26");
    expect(allDayLastDate("2026-12-24T00:00:00.000Z", null)).toBe("2026-12-24");
    expect(allDayLastDate("2026-12-24T00:00:00.000Z", "2026-12-24T00:00:00.000Z")).toBe("2026-12-24");
  });

  it("formats all-day dates without shifting them into the reader's zone", () => {
    const day = { startsAt: "2026-12-24T00:00:00.000Z", endsAt: "2026-12-25T00:00:00.000Z", allDay: true };
    const inLosAngeles = formatInviteWhen(day, "en", "America/Los_Angeles");
    expect(inLosAngeles).toBe(formatInviteWhen(day, "en", "Pacific/Kiritimati"));
    expect(inLosAngeles).toContain("December 24");
    expect(formatInviteWhen({ ...day, endsAt: "2026-12-27T00:00:00.000Z" }, "en", "UTC")).toMatch(/24.*26/);
  });

  it("formats a timed event in the reader's zone", () => {
    const meeting = { startsAt: "2026-12-08T15:00:00.000Z", endsAt: "2026-12-08T16:00:00.000Z", allDay: false };
    expect(formatInviteWhen(meeting, "en", "Asia/Tokyo")).toMatch(/December 9.*12:00.*1:00\s?AM/);
    expect(formatInviteWhen(meeting, "en", "America/New_York")).toMatch(/December 8.*10:00.*11:00\s?AM/);
  });

  it("compares the organizer's wall clock with the reader's", () => {
    const start = "2026-12-08T15:00:00.000Z";
    expect(organizerZoneDiffers(start, "America/New_York", "Asia/Tokyo")).toBe(true);
    expect(organizerZoneDiffers(start, "Asia/Seoul", "Asia/Tokyo")).toBe(false);
    expect(organizerZoneDiffers(start, null, "Asia/Tokyo")).toBe(false);
  });

  it("accepts only runtime-known zones and https meeting links", () => {
    expect(knownTimeZone("Europe/London")).toBe("Europe/London");
    expect(knownTimeZone("W. Europe Standard Time")).toBeNull();
    expect(safeConferenceUrl("https://teams.microsoft.com/l/meetup-join/1")).toBe("https://teams.microsoft.com/l/meetup-join/1");
    expect(safeConferenceUrl("http://zoom.us/j/1")).toBeNull();
    expect(safeConferenceUrl("javascript:alert(1)")).toBeNull();
  });
});
