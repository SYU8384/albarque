import { expect, it } from "vitest";
import { followUpInputInstant, followUpLocalInput, validateEmailFollowUpCommand } from "./email-follow-ups";
const now = Date.parse("2026-11-01T00:00:00Z");
const base = { messageId: "11111111-1111-4111-8111-111111111111", action: "schedule", expectedRevision: 0, dueAt: "2026-11-02T09:00:00+09:00", note: " Wait for signature " };
it("normalizes explicit time boundaries and keeps concurrency preconditions", () => {
  expect(validateEmailFollowUpCommand(base, now)).toEqual({ ...base, dueAt: "2026-11-02T00:00:00.000Z", note: "Wait for signature" });
});
it.each([{ dueAt: "2020-01-01T00:00:00Z" }, { dueAt: "2030-11-01T00:00:00Z" }, { dueAt: "2026-12-32T00:00:00Z" }, { dueAt: "2027-02-30T00:00:00Z" }, { dueAt: "2026-11-02T09:00" }, { expectedRevision: -1 }, { expectedRevision: 0.5 }, { messageId: "other" }, { action: "send_email" }, { note: "x".repeat(1001) }])("rejects invalid inputs: %j", change => expect(validateEmailFollowUpCommand({ ...base, ...change }, now)).toBeNull());
it("requires a progress note and retains the actual reminder boundary across local formatting", () => {
  expect(validateEmailFollowUpCommand({ ...base, action: "record", note: " " }, now)).toBeNull();
  expect(validateEmailFollowUpCommand({ ...base, action: "complete", dueAt: undefined }, now)?.action).toBe("complete");
  const iso = new Date(2026,10,2,9,30).toISOString();
  expect(followUpInputInstant(followUpLocalInput(iso))).toBe(iso);
  expect(followUpInputInstant("2026-02-31T09:00")).toBeNull();
});
