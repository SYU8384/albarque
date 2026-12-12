import { describe, expect, it } from "vitest";
import { billDeadline, billProblems, missedDate, nextBillDate, paymentLinkProblem } from "./bills";
import { recordRules } from "./record-rules";

describe("nextBillDate", () => {
  it("keeps the anchor day across short months and steps weekly from the anchor", () => {
    expect(nextBillDate("2027-01-15", "monthly", "2027-02-20")).toBe("2027-03-15");
    expect(nextBillDate("2027-01-31", "quarterly", "2027-02-01")).toBe("2027-04-30");
    expect(nextBillDate("2027-01-04", "weekly", "2027-01-12")).toBe("2027-01-18");
    expect(nextBillDate("2027-03-01", "monthly", "2027-01-01")).toBe("2027-03-01");
    expect(nextBillDate("2027-03-01", "fortnightly", "2027-01-01")).toBeNull();
  });
});

describe("missedDate", () => {
  const trial = { status: "active", anchor: "2026-11-01", cycle: "monthly", trial_end: "2026-11-01" };

  it("flags a trial end only in the week after it and before a payment follows", () => {
    expect(missedDate(trial, undefined, "2026-11-03")).toBe("2026-11-01");
    expect(missedDate(trial, { date: "2026-11-01", period: "2026-11-01" }, "2026-11-03")).toBeUndefined();
    // Kept the subscription and kept paying: no flag a month later.
    expect(missedDate(trial, undefined, "2026-12-10")).toBeUndefined();
    // An older cancel-by date doesn't hide a recent trial end.
    expect(missedDate({ ...trial, cancel_by: "2026-12-01", trial_end: "2026-12-08" }, undefined, "2026-12-10")).toBe("2026-12-08");
  });

  it("flags a scheduled payment with no linked charge only when reminders are on", () => {
    const bill = { status: "active", anchor: "2026-10-05", cycle: "monthly" };
    expect(missedDate(bill, undefined, "2026-12-08")).toBeUndefined();
    expect(missedDate({ ...bill, remind_days: 2 }, undefined, "2026-12-08")).toBe("2026-12-05");
    expect(missedDate({ ...bill, remind_days: 2 }, { date: "2026-12-05", period: "2026-12-05" }, "2026-12-08")).toBeUndefined();
    expect(missedDate({ ...bill, remind_days: 2, status: "ended" }, undefined, "2026-12-08")).toBeUndefined();
  });
});

describe("billDeadline", () => {
  it("prefers an upcoming cancel-by date, then the trial end, then the payment", () => {
    const data = { anchor: "2026-12-20", cancel_by: "2026-12-18", trial_end: "2026-12-19" };
    expect(billDeadline(data, "2026-12-20", "2026-12-10")).toEqual({ date: "2026-12-18", kind: "cancel" });
    expect(billDeadline({ ...data, cancel_by: null }, "2026-12-20", "2026-12-10")).toEqual({ date: "2026-12-19", kind: "trial" });
    expect(billDeadline({ anchor: "2026-01-20", cancel_by: "2026-01-18" }, "2027-01-20", "2026-12-10")).toEqual({ date: "2027-01-20", kind: "payment" });
    // A passed cancel-by date doesn't hide the trial end or the first payment after it.
    expect(billDeadline(data, "2026-12-20", "2026-12-19")).toEqual({ date: "2026-12-19", kind: "trial" });
    expect(billDeadline(data, "2026-12-20", "2026-12-20")).toEqual({ date: "2026-12-20", kind: "payment" });
  });
});

describe("record rules", () => {
  it("checks bills and payment links for Expense book only", async () => {
    expect(billProblems("bills", { status: "active" })).toHaveLength(1);
    expect(billProblems("bills", { status: "review", currency: "usd" })).toHaveLength(1);
    expect(billProblems("bills", { status: "review", domain: "localhost" })).toHaveLength(1);
    expect(billProblems("expenses", { status: "active" })).toEqual([]);
    expect(billProblems("expenses", { bill_id: "b1", kind: "income" })).toHaveLength(1);
    expect(billProblems("expenses", { bill_id: "b1", kind: "spend" })).toEqual([]);
    expect(paymentLinkProblem({ amount: 10, kind: "transfer" }, undefined, { id: "b1", data: { status: "active" } })).toBeTruthy();
    expect(paymentLinkProblem({ amount: 5 }, undefined, { id: "b1", data: { status: "active" } })).toBeUndefined();
    expect(paymentLinkProblem({ amount: -5 }, undefined, { id: "b1", data: { status: "active" } })).toBeDefined();
    expect(paymentLinkProblem({ amount: 5 }, "b2", { id: "b1", data: { status: "active" } })).toBeDefined();

    const rules = recordRules("org.albarque.expenses")!;
    const get = async (_: string, id: string) => (id === "b1" ? { id, data: { status: "review" } } : undefined);
    await expect(rules.checkPatch!("expenses", { amount: 5 }, { bill_id: "b1" }, get)).resolves.toHaveLength(1);
    await expect(rules.checkPatch!("expenses", { amount: 5 }, { note: "x" }, get)).resolves.toEqual([]);
    const active = async (_: string, id: string) => ({ id, data: { status: "active" } });
    // The amount checked is the one being saved, and amount edits on a linked payment are checked too.
    await expect(rules.checkPatch!("expenses", { amount: -5 }, { amount: 5, bill_id: "b1" }, active)).resolves.toEqual([]);
    await expect(rules.checkPatch!("expenses", { amount: 5 }, { amount: -5, bill_id: "b1" }, active)).resolves.toHaveLength(1);
    await expect(rules.checkPatch!("expenses", { amount: 5, bill_id: "b1" }, { amount: -5 }, active)).resolves.toHaveLength(1);
    await expect(rules.checkPatch!("expenses", { amount: 5, bill_id: "b1" }, { amount: 6 }, active)).resolves.toEqual([]);
    // A split payment is checked by its total: a share of 0 is fine, a total of 0 isn't.
    await expect(rules.checkPatch!("expenses", { amount: 40, paid: 120, bill_id: "b1" }, { amount: 0 }, active)).resolves.toEqual([]);
    await expect(rules.checkPatch!("expenses", { amount: 40, paid: 120, bill_id: "b1" }, { paid: 0 }, active)).resolves.toHaveLength(1);
    // An unlinked payment is stored without bill_id, so version 0.1.7 can still edit it.
    expect(rules.prepare!("expenses", { amount: 5, bill_id: null })).toEqual({ amount: 5 });
    expect(rules.prepare!("expenses", { amount: 5, bill_id: "b1" })).toEqual({ amount: 5, bill_id: "b1" });
    expect(rules.prepare!("bills", { service: "x", domain: null })).toEqual({ service: "x", domain: null });
    expect(recordRules("org.albarque.nutrition")).toBeUndefined();
    expect(recordRules("constructor")).toBeUndefined();
  });
});
