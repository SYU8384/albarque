// @vitest-environment node
import { expect, it } from "vitest";
import { repeatingCandidates } from "./bills";
import { lockedCounts } from "./runtime";
import type { StoredRecord } from "./store";

const charge = (merchant: string, date: string, amount: number, extra: Record<string, unknown> = {}) =>
  ({ id: `${merchant}-${date}`, data: { merchant, date, amount, ...extra } }) as unknown as StoredRecord;

it("finds a monthly charge at a steady price, newest first, and skips shops, tracked services and linked payments", () => {
  const expenses = [
    charge("Streamly", "2026-12-03", 9.99), charge("Corner Cafe", "2026-12-02", 4), charge("Corner Cafe", "2026-12-01", 4),
    charge("Streamly", "2026-11-03", 9.99), charge("Corner Cafe", "2026-11-28", 5), charge("Streamly", "2026-10-02", 9.49),
    charge("Gym", "2026-12-01", 30), charge("Gym", "2026-11-01", 30), charge("Gym", "2026-10-01", 30),
    charge("Linked", "2026-12-01", 8, { bill_id: "b" }), charge("Linked", "2026-11-01", 8, { bill_id: "b" }), charge("Linked", "2026-10-01", 8, { bill_id: "b" }),
  ];
  const tracked = [{ id: "g", data: { service: "Gym", status: "dismissed" } }] as unknown as StoredRecord[];
  const found = repeatingCandidates(expenses, tracked, "USD");
  expect(found.map(f => f.data.service)).toEqual(["Streamly"]);
  expect(found[0].data).toMatchObject({ amount: 9.99, currency: "USD", cycle: "monthly", anchor: "2027-01-03", estimated: true });
  expect(found[0].evidence.quote).toBe("2026-12-03: 9.99 · 2026-11-03: 9.99 · 2026-10-02: 9.49");
});

it("counts locked statements per sender across ordinary reads and bills-only scans, once each", () => {
  expect(lockedCounts({
    locked: [{ sender: "a@bank.example", messages: ["m1", "m2"] }, { sender: "@empty.example", messages: [] }],
    extrasLocked: [{ sender: "a@bank.example", messages: ["m2", "m3"] }, { sender: "@shop.example", messages: ["m4"] }],
  })).toEqual([{ sender: "a@bank.example", count: 3 }, { sender: "@shop.example", count: 1 }]);
});

it("keeps the 31st as the payment day when the next month is shorter", () => {
  const expenses = [charge("Streamly", "2027-03-31", 10), charge("Streamly", "2027-02-28", 10), charge("Streamly", "2027-01-31", 10)];
  const [found] = repeatingCandidates(expenses, [], "USD");
  expect(found.data.anchor).toBe("2027-03-31");
});
