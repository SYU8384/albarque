import { describe, expect, it } from "vitest";
import type { InboxMessageListItem } from "./types";
import { emailAging, emailNeedsOlderReview, emailAttentionRevision, emailEligibleToday, emailPresentationKey, groupEmailDeliveries } from "./email-attention";

const DAY = 86_400_000;
const now = new Date("2026-11-07T12:00:00Z");
function message(age: number, patch: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return {
    id: "mail", accountId: "account-a", accountEmail: "a@example.com", deliveryKey: "verified-key", provider: "gmail",
    fromEmail: "sender@example.com", sender: "Sender", subject: "Request", recipients: [], preview: "", cardPreview: "",
    cardContentFlags: [], attachments: [], verificationMatched: false,
    receivedAt: new Date(now.getTime() - age * DAY).toISOString(), workflowState: "suggestions", recommendedAction: "reply",
    urgencyReasons: [], managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
    ...patch,
  };
}
describe("email grouping and Aging", () => {
  it("groups verified cross-account deliveries and retains each copy's read state and category", () => {
    const first = message(1, { isUnread: true });
    const second = message(1, { id: "copy", accountId: "account-b", accountEmail: "b@example.com", isUnread: false, workflowState: "important" });
    const grouped = groupEmailDeliveries([first, second]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].deliveryCopies).toEqual([
      expect.objectContaining({ id: "mail", isUnread: true, workflowState: "suggestions" }),
      expect.objectContaining({ id: "copy", isUnread: false, workflowState: "important" }),
    ]);
    expect(first.isUnread).toBe(true);
    expect(second.isUnread).toBe(false);
    expect(emailPresentationKey(grouped[0])).toBe(emailPresentationKey(first));
  });
  it("preserves distinct or unverifiable mail and same-account repetitions", () => {
    expect(groupEmailDeliveries([message(0), message(0, { id: "other", deliveryKey: "another" })])).toHaveLength(2);
    expect(groupEmailDeliveries([message(0), message(0, { id: "repeat" })])).toHaveLength(2);
    expect(groupEmailDeliveries([message(0, { deliveryKey: undefined }), message(0, { id: "missing", accountId: "b", deliveryKey: undefined })])).toHaveLength(2);
  });
  it("keeps off-page copy metadata and applies an updated visible copy's read state", () => {
    const visible = message(1, { isUnread: false, deliveryCopies: [
      { id: "mail", accountId: "account-a", isUnread: true, workflowState: "suggestions" },
      { id: "off-page", accountId: "b", isUnread: true, workflowState: "suggestions" },
    ] });
    const result = groupEmailDeliveries([visible])[0];
    expect(result.deliveryCopies).toHaveLength(2);
    expect(result.deliveryCopies?.find(copy => copy.id === "mail")?.isUnread).toBe(false);
    expect(result.isUnread).toBe(true);
  });
  it("honors legacy Done and pins on either delivery", () => {
    const item = groupEmailDeliveries([message(40), message(40, { id: "copy", accountId: "b" })])[0];
    const state = { done: {}, dismissed: {}, pinned: { "email:copy": true } };
    expect(emailEligibleToday(item, now, state)).toBe(true);
    expect(emailEligibleToday(item, now, { ...state, done: { "email:copy": true } })).toBe(false);
  });
  // Windows shortened so Today drains by itself: a reply request keeps its row for 7 days and
  // other undated work for 5 (both were 14), and the older-item review lasts 14 days (was 30).
  it("shows a quiet reply request at day 7 and ends its 14-day review window at day 21", () => {
    expect(emailAging(message(7 - 1 / DAY), now)).toBeUndefined();
    expect(emailAging(message(7), now)).toMatchObject({ kind: "quiet", visible: true });
    expect(emailAging(message(21), now)).toMatchObject({ visible: false });
    expect(emailEligibleToday(message(21), now)).toBe(false);
  });
  it("shows quiet undated work at day 5, and keeps urgent work for the full week", () => {
    const work = (age: number, priority: "high" | "medium" = "medium") => message(age, { triage: { ...message(age).triage, queue: "to_do", priority } });
    expect(emailAging(work(5 - 1 / DAY), now)).toBeUndefined();
    expect(emailAging(work(5), now)).toMatchObject({ kind: "quiet", visible: true });
    expect(emailAging(work(6, "high"), now)).toBeUndefined();
    expect(emailAging(work(7, "high"), now)).toMatchObject({ kind: "quiet", visible: true });
  });
  it("limits urgent visibility to seven days and ignores classification refresh timestamps", () => {
    const item = message(7, { triage: { ...message(7).triage, priority: "high", updatedAt: now.toISOString() }, updatedAt: now.toISOString() });
    expect(emailAging(item, now)).toMatchObject({ kind: "quiet", visible: true });
    expect(emailEligibleToday(item, now)).toBe(false);
    expect(emailEligibleToday({ ...item, conversationActivityAt: now.toISOString() }, now)).toBe(true);
  });
  // An overdue request keeps its row for 3 days past the deadline (was 7).
  it("gives overdue obligations three days followed by a 14-day Aging window", () => {
    const withDeadline = (days: number) => message(100, { triage: { ...message(100).triage, dueAt: new Date(now.getTime() - days * DAY).toISOString() } });
    expect(emailEligibleToday(withDeadline(2), now)).toBe(true);
    expect(emailAging(withDeadline(3), now)).toMatchObject({ kind: "deadline", visible: true });
    expect(emailAging(withDeadline(17), now)).toMatchObject({ visible: false });
    expect(emailEligibleToday(withDeadline(17), now)).toBe(false);
    expect(emailEligibleToday({ ...withDeadline(17), conversationActivityAt: now.toISOString() }, now)).toBe(true);
  });
  it("surfaces old dated mail when its deadline arrives, including local date-only deadlines", () => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59).toISOString();
    const item = message(100, { triage: { ...message(100).triage, dueAt: day } });
    expect(emailEligibleToday(item, now)).toBe(true);
    const dateOnly = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(emailEligibleToday({ ...item, triage: { ...item.triage, dueAt: dateOnly } }, now)).toBe(true);
  });
  it("retains confirmed expiry for seven days, with explicit pin override and revision invalidation", () => {
    const item = message(0);
    const key = emailPresentationKey(item);
    const state = { done: {}, dismissed: {}, expired: { [key]: { confirmedAt: new Date(now.getTime() - 7 * DAY).toISOString(), revision: emailAttentionRevision(item) } } };
    expect(emailAging(item, now, state)).toMatchObject({ kind: "expired", visible: false });
    expect(emailEligibleToday(item, now, state)).toBe(false);
    expect(emailEligibleToday(item, now, { ...state, pinned: { [key]: true } })).toBe(true);
    const renewed = { ...item, triage: { ...item.triage, dueAt: new Date(now.getTime() + DAY).toISOString() } };
    expect(emailAging(renewed, now, state)).toBeUndefined();
    expect(emailEligibleToday(renewed, now, state)).toBe(true);
  });
  it.each(["important", "waiting", "fyi"] as const)("ages %s independently of Today eligibility", workflowState => {
    const item = message(20, { workflowState });
    expect(emailAging(item, now)).toMatchObject({ kind: "quiet", visible: true });
    expect(emailEligibleToday(item, now)).toBe(false);
    expect(emailEligibleToday(item, now, { done: {}, dismissed: {}, pinned: { [emailPresentationKey(item)]: true } })).toBe(true);
  });
});

describe("Today older-item review scope", () => {
  it("reviews only aged Needs action mail, excluding pins and presentation archives", () => {
    const old = message(20);
    expect(emailNeedsOlderReview(old, now)).toBe(true);
    for (const workflowState of ["important", "waiting", "fyi", "done", "spam", "trash"] as const)
      expect(emailNeedsOlderReview({ ...old, workflowState }, now)).toBe(false);
    expect(emailNeedsOlderReview({ ...old, isPinned: true }, now)).toBe(false);
    for (const flag of ["done", "dismissed", "pinned"] as const)
      expect(emailNeedsOlderReview(old, now, { done: {}, dismissed: {}, [flag]: { [emailPresentationKey(old)]: true } })).toBe(false);
    expect(emailNeedsOlderReview(message(44), now)).toBe(false);
  });
});

it.each(["done", "dismissed"] as const)("retains %s after the same source loses or changes its delivery fingerprint", kind => {
  const state = { done: {}, dismissed: {}, [kind]: { "email:delivery:old": { emailId: "mail" } } };
  expect(emailEligibleToday(message(0, { deliveryKey: undefined }), now, state)).toBe(false);
  expect(emailEligibleToday(message(0, { deliveryKey: "new" }), now, state)).toBe(false);
  expect(emailEligibleToday(message(0, { id: "unrelated", deliveryKey: "different" }), now, state)).toBe(true);
});

it.each(["done", "dismissed"] as const)("retains %s when a saved grouped copy becomes the only visible source", kind => {
  const state = { done: {}, dismissed: {}, [kind]: { old: { emailId: "original", emailIds: ["original", "copy"] } } };
  expect(emailEligibleToday(message(0, { id: "copy", deliveryKey: undefined }), now, state)).toBe(false);
});
describe("snoozed mail and Today", () => {
  it("keeps snoozed mail out of Today until it wakes, and dates it by its wake time", () => {
    const state = { done: {}, dismissed: {}, pinned: {} };
    const snoozed = message(0, { snoozedUntil: new Date(Date.now() + DAY).toISOString() });
    expect(emailEligibleToday(snoozed, now, state)).toBe(false);
    const woken = message(5, { wokenAt: new Date(now.getTime() - 60_000).toISOString() });
    expect(emailAging(woken, now)).toEqual(emailAging(message(0), now));
  });
});
