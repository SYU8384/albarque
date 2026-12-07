import { describe, expect, it } from "vitest";
import { inviteScheduleEvent, type ScheduleInvite } from "@/lib/updates-schedule";
import { attachmentsCarryInvite, calendarInviteMessageIds } from "./email-calendar-invites";
import { buildProposalCandidates } from "./proposal-pipeline";
import { emailInviteScheduleEvents } from "./updates-schedule";

/** Step 7c: one event, one suggestion. A parsed invite replaces the title-and-date guesses. */

type Row = Record<string, unknown>;
function fakeDb(rows: Row[]) {
  return {
    from: () => {
      const filters: Array<(row: Row) => boolean> = [];
      const chain = {
        select: () => chain,
        eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return chain; },
        in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return chain; },
        order: () => chain,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows.filter(row => filters.every(test => test(row))), error: null }).then(resolve),
      };
      return chain;
    },
  } as never;
}

const invite: ScheduleInvite = {
  method: "REQUEST", status: "CONFIRMED", summary: "Design review", starts_at: "2027-01-12T15:00:00+00:00",
  ends_at: "2027-01-12T16:00:00+00:00", all_day: false, rrule: null, location: "Room 4", partstat: "NEEDS-ACTION", recurrence_id: null,
};

describe("attachmentsCarryInvite", () => {
  it("counts a REQUEST or CANCEL calendar part, not a plain calendar file or other attachments", () => {
    expect(attachmentsCarryInvite([{ filename: "invite.ics", contentType: "text/calendar", calendarMethod: "REQUEST" }])).toBe(true);
    expect(attachmentsCarryInvite([{ filename: "x", contentType: "text/calendar; method=CANCEL", calendarMethod: "cancel" }])).toBe(true);
    expect(attachmentsCarryInvite([{ filename: "event.ics", contentType: "text/calendar", calendarMethod: "PUBLISH" }])).toBe(false);
    expect(attachmentsCarryInvite([{ filename: "event.ics", contentType: "text/calendar" }])).toBe(false);
    expect(attachmentsCarryInvite([{ filename: "a.pdf", contentType: "application/pdf", calendarMethod: "REQUEST" }])).toBe(false);
    expect(attachmentsCarryInvite(null)).toBe(false);
  });
});

describe("calendarInviteMessageIds", () => {
  it("finds the user's invite messages only", async () => {
    const db = fakeDb([
      { user_id: "alice", message_id: "m1", method: "REQUEST" },
      { user_id: "alice", message_id: "m2", method: "REPLY" },
      { user_id: "bob", message_id: "m3", method: "REQUEST" },
    ]);
    const ids = await calendarInviteMessageIds(db, "alice", [
      { id: "m1" }, { id: "m2" }, { id: "m3" },
      { id: "m4", attachment_summaries: [{ filename: "invite.ics", contentType: "text/calendar", calendarMethod: "REQUEST" }] },
    ]);
    expect([...ids].sort()).toEqual(["m1", "m4"]);
  });
});

describe("proposal topic for an invite", () => {
  it("keys a calendar proposal by its iCalendar UID, so a later update merges", () => {
    const item = (title: string, startsAt: string) => ({
      id: crypto.randomUUID(), kind: "create_calendar_item" as const,
      calendarItem: { title, kind: "call" as const, startsAt, icalUid: "Sync-42@Example.org" },
    });
    const [first, moved] = buildProposalCandidates([item("Design review", "2027-01-12T15:00:00Z"), item("Design review (moved)", "2027-01-13T15:00:00Z")] as never);
    expect(first.topicKey).toBe(moved.topicKey);
    expect(first.topicKey).toMatch(/^ical:/);
    const [plain] = buildProposalCandidates([{ id: "x", kind: "create_calendar_item", calendarItem: { title: "Design review", kind: "call", startsAt: "2027-01-12T15:00:00Z" } }] as never);
    expect(plain.topicKey).toMatch(/^alias:/);
  });
});

describe("inviteScheduleEvent", () => {
  it("reads one dated interval from a parsed invite", () => {
    expect(inviteScheduleEvent({ id: "m1", version: "v1", invite })).toEqual({
      type: "email", id: "m1", version: "v1", title: "Design review", startsAt: "2027-01-12T15:00:00.000Z",
      endsAt: "2027-01-12T16:00:00.000Z", location: "Room 4", tentative: true,
    });
    expect(inviteScheduleEvent({ id: "m1", version: "", invite: { ...invite, partstat: "ACCEPTED" } })?.tentative).toBe(false);
  });

  it("skips what the text rules skipped: repeating, cancelled, declined, all-day and open-ended", () => {
    for (const change of [
      { rrule: "FREQ=WEEKLY" }, { method: "CANCEL" }, { status: "CANCELLED" }, { partstat: "DECLINED" },
      { all_day: true }, { ends_at: null }, { ends_at: invite.starts_at },
    ]) expect(inviteScheduleEvent({ id: "m1", version: "", invite: { ...invite, ...change } })).toBeUndefined();
  });
});

describe("emailInviteScheduleEvents", () => {
  it("decides for invite messages only, per user, and gives up on several invites in one message", async () => {
    const db = fakeDb([
      { user_id: "alice", message_id: "m1", ...invite },
      { user_id: "alice", message_id: "m2", ...invite, method: "CANCEL" },
      { user_id: "alice", message_id: "m3", ...invite },
      { user_id: "alice", message_id: "m3", ...invite, recurrence_id: "2027-01-19T15:00:00Z" },
      { user_id: "bob", message_id: "m4", ...invite },
    ]);
    const events = await emailInviteScheduleEvents(db, "alice", ["m1", "m2", "m3", "m4", "m5"], new Map([["m1", "v9"]]));
    expect(events.get("m1")).toMatchObject({ id: "m1", version: "v9", title: "Design review" });
    expect(events.has("m2") && events.get("m2")).toBe(undefined);
    expect(events.has("m2")).toBe(true);
    expect(events.has("m3") && events.get("m3")).toBe(undefined);
    expect(events.has("m4")).toBe(false);
    expect(events.has("m5")).toBe(false);
  });
});
