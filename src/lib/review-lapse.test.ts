import { expect, it } from "vitest";
import { reviewPacketLapsed } from "./review-lapse";

const now = new Date("2026-11-21T13:00:00Z");
const packet = (mutations: object[], patch: object = {}) => ({ status: "pending", source: { type: "email" }, userEditedFields: [], mutations, ...patch });

it("lapses when every proposed item is tied to a date more than a day past", () => {
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-15" } }]), now)).toBe(true);
  expect(reviewPacketLapsed(packet([{ suggestionAssessment: { deadlineAt: "2026-11-08T14:59:00Z" } }]), now)).toBe(true);
  expect(reviewPacketLapsed(packet([{ calendarItem: { startsAt: "2026-11-04T03:25:00Z", endsAt: "2026-11-04T04:00:00Z" } }]), now)).toBe(true);
});

it("keeps recent, future, undated, partly dated, edited, requested and settled suggestions", () => {
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-20" } }]), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { dueAt: "2026-12-08T14:59:59Z" } }]), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: {} }]), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-01" } }, { task: {} }]), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-01" } }], { userEditedFields: ["title"] }), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-01" } }], { source: { type: "chat" } }), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-01" } }], { status: "approved" }), now)).toBe(false);
  expect(reviewPacketLapsed(packet([{ task: { deadlineDate: "2026-11-01" }, selected: false }]), now)).toBe(false);
});
