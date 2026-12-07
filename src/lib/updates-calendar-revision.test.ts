import { describe, expect, it } from "vitest";
import type { AgentEmailWorkspaceProposalSpec } from "./types";
import { calendarPlaceholderInstructions, explicitlyReplacesOccurrence, reconcileCalendarProposals } from "./updates-calendar-revision";

describe("calendar placeholder guidance", () => {
  it("asks for an all-day placeholder with an inferred year for a dated, untimed event", () => {
    expect(calendarPlaceholderInstructions).toMatch(/allDay=true/);
    expect(calendarPlaceholderInstructions).toMatch(/received date/);
    expect(calendarPlaceholderInstructions).toMatch(/no clock time/);
  });

  it("keeps an all-day placeholder proposal for a future date", () => {
    const placeholder: AgentEmailWorkspaceProposalSpec = {
      kind: "calendar_item", title: "Joint seminar dinner", reason: "Date confirmed, time not.",
      evidence: ["dinner for Friday, December 18"],
      calendarItem: { kind: "other", startsAt: "2026-12-18T00:00:00+09:00", allDay: true },
    };
    expect(reconcileCalendarProposals([placeholder], [], "Asia/Tokyo", Date.parse("2026-11-22T00:00:00+09:00"))).toEqual([placeholder]);
  });

  it("drops an all-day placeholder whose date is already past", () => {
    const stale: AgentEmailWorkspaceProposalSpec = {
      kind: "calendar_item", title: "Joint seminar dinner", reason: "Wrong year.",
      evidence: ["dinner for Friday, December 18"],
      calendarItem: { kind: "other", startsAt: "2025-12-18T00:00:00+09:00", allDay: true },
    };
    expect(reconcileCalendarProposals([stale], [], "Asia/Tokyo", Date.parse("2026-11-22T00:00:00+09:00"))).toEqual([]);
  });
});

const zone = "Asia/Tokyo";
const now = Date.parse("2026-11-05T00:00:00+09:00");
const tuesdays = ["11-10", "11-17", "11-24", "12-01"];
const thursdays = ["11-12", "11-19", "11-26", "12-03"].map((date, index) => ({
  id: "thursday-" + index, title: "Prescott’s seminar", startsAt: "2026-" + date + "T10:40:00+09:00",
}));
const schedule = "Joint sessions on Tuesdays, November 10, 17, 24 and December 1, 10:40–12:20 in room 8-105.";
const proposals: AgentEmailWorkspaceProposalSpec[] = tuesdays.map((date, index) => ({
  id: date,
  kind: "calendar_item",
  title: "Prescott seminar",
  reason: "Confirmed joint seminar session.",
  existingObjectId: thursdays[index].id,
  evidence: index === 3 ? [schedule, "You're scheduled to present on December 1."] : [schedule],
  calendarItem: {
    kind: "other",
    startsAt: "2026-" + date + "T10:40:00+09:00",
    endsAt: "2026-" + date + "T12:20:00+09:00",
    location: "8-105",
    notes: index === 3 ? "You're presenting." : undefined,
  },
}));

describe("Prescott seminar schedule revision", () => {
  it("suggests the four Tuesdays without editing Thursday slots based on proximity alone", () => {
    const result = reconcileCalendarProposals(proposals, thursdays, zone, now);
    expect(result.map(proposal => proposal.calendarItem?.startsAt)).toEqual(proposals.map(proposal => proposal.calendarItem?.startsAt));
    expect(result.every(proposal => !proposal.existingObjectId && proposal.calendarItem?.location === "8-105")).toBe(true);
    expect(result[3].calendarItem?.notes).toBe("You're presenting.");
  });

  it("updates only the explicitly replaced occurrence and skips an already scheduled Tuesday", () => {
    const revision = [{ ...proposals[0], evidence: ["The seminar moved from Thursday, November 12 to Tuesday, November 10."] }, ...proposals.slice(1)];
    const result = reconcileCalendarProposals(revision, [
      ...thursdays, { id: "google:duplicate", title: "Prescott seminar", startsAt: "2026-11-17T01:40:00Z", readOnly: true },
    ], zone, now);
    expect(result.map(proposal => [proposal.id, proposal.existingObjectId])).toEqual([
      ["11-10", "thursday-0"], ["11-24", undefined], ["12-01", undefined],
    ]);
  });

  it("recognizes the PDF title when the calendar title adds the organizer", () => {
    const sourceDates = [...proposals, {
      ...proposals[3], id: "12-15", existingObjectId: undefined,
      calendarItem: { ...proposals[3].calendarItem, startsAt: "2026-12-15T10:40:00+09:00", endsAt: "2026-12-15T12:20:00+09:00" },
    }].map(proposal => ({ ...proposal, title: "Joint Seminar" }));
    const saved = sourceDates.map(proposal => ({
      id: "saved-" + proposal.id, title: "Prescott joint seminar", startsAt: proposal.calendarItem!.startsAt!,
      endsAt: proposal.calendarItem!.endsAt, location: "Room 8-105", readOnly: true,
    }));
    expect(reconcileCalendarProposals(sourceDates, [...thursdays, ...saved], zone, now)).toEqual([]);
    expect(reconcileCalendarProposals([sourceDates[0]], [{ ...saved[0], location: "Room 8-106" }], zone, now)).toHaveLength(1);
    expect(reconcileCalendarProposals([sourceDates[0]], [{ ...saved[0], endsAt: "2026-11-10T11:40:00+09:00" }], zone, now)).toHaveLength(1);
  });

  it("requires replacement evidence from the current schedule", () => {
    const revision = { ...proposals[0], evidence: ["November 10 replaces November 12."] };
    expect(reconcileCalendarProposals([revision], thursdays, zone, now, () => false)[0].existingObjectId).toBeUndefined();
  });

  it("rejects a tentative or negative replacement and keeps external occurrences read-only", () => {
    const oldStart = thursdays[0].startsAt;
    const newStart = proposals[0].calendarItem!.startsAt!;
    expect(explicitlyReplacesOccurrence(["November 10 does not replace November 12."], oldStart, newStart, zone)).toBe(false);
    expect(explicitlyReplacesOccurrence(["November 10 might replace November 12."], oldStart, newStart, zone)).toBe(false);
    const explicit = { ...proposals[0], evidence: ["November 10 replaces November 12."] };
    expect(reconcileCalendarProposals([explicit], [{ ...thursdays[0], readOnly: true }], zone, now)[0].existingObjectId).toBeUndefined();
  });
});
