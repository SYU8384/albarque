// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calendarCommitmentFingerprint, calendarGapSuggestion } from "./calendar-gap-evidence";

const quote = { sourceId: "current", quote: "dinner for Friday, December 18" };
function mail(commitment: object, receivedAt = "2026-11-18T12:52:00.000Z") {
  const content = { text_body: "We're planning a joint seminar dinner for Friday, December 18.", html_body: null, attachment_summaries: [] };
  return {
    id: "mail-1", subject: "Joint Seminar Gathering", received_at: receivedAt, ...content,
    triage_decision_evidence: {
      calendarCommitmentFingerprint: calendarCommitmentFingerprint(content),
      assessment: { relationship: "directed", consequence: "routine", next: "none", urgency: "low", resolution: "open", confidence: .8, evidence: [], calendarCommitment: commitment },
    },
  };
}
const placeholder = { title: "Joint seminar dinner", startsAt: "2026-12-18", allDay: true, location: "", confirmation: quote, timing: quote };
const now = Date.parse("2026-11-22T00:00:00Z");

describe("calendarGapSuggestion all-day placeholders", () => {
  it("keeps the stated date as the stored all-day instant, whatever the user's time zone", () => {
    // All-day entries are stored as their date at 12:00 UTC, so the date must not shift with the offset.
    for (const timeZone of ["Asia/Tokyo", "America/Los_Angeles", "Pacific/Auckland"]) {
      expect(calendarGapSuggestion(mail(placeholder), timeZone, now)).toEqual({
        title: "Joint seminar dinner", location: "", timeZone, startsAt: "2026-12-18T12:00:00.000Z", allDay: true,
      });
    }
  });
  it("stays current through the placeholder's own day and then lapses", () => {
    expect(calendarGapSuggestion(mail(placeholder), "Asia/Tokyo", Date.parse("2026-12-18T10:00:00+09:00"))).toBeDefined();
    expect(calendarGapSuggestion(mail(placeholder), "Asia/Tokyo", Date.parse("2026-12-19T00:30:00+09:00"))).toBeUndefined();
    expect(calendarGapSuggestion(mail(placeholder), "Asia/Tokyo", Date.parse("2026-12-19T00:30:00+09:00"), { includePast: true })).toBeDefined();
  });
  it("ignores a date that ended before the email arrived", () => {
    expect(calendarGapSuggestion(mail({ ...placeholder, startsAt: "2026-11-10" }), "Asia/Tokyo", now, { includePast: true })).toBeUndefined();
  });
});
