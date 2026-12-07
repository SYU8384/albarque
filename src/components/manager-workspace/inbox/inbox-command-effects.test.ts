import { describe, expect, it } from "vitest";
import type { EmailLabelWithCounts, InboxMessageDetail, InboxMessageListItem, PendingEmailDraft } from "@/lib/types";
import { emptyInboxCounts, type InboxPage } from "../inbox-cache";
import {
  adjustCategoryUnread, applyBulkReadToPage, bulkSelectionIncludes, navigationCountsAfterBulkRead, neighbourSelection,
  notUpdatedMessageIds, readTargets, reconcileCommandResult, reconcileMessageDrafts, reconcileSavedLabels, selectionAfterRemoval, type BulkReadContext,
} from "./inbox-command-effects";

function message(id: string, overrides: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return { id, sender: "Sender <s@example.com>", subject: id, preview: "", receivedAt: "2026-11-01T00:00:00.000Z",
    workflowState: "important", isUnread: true, ...overrides } as InboxMessageListItem;
}
const triage = (overrides: Record<string, unknown> = {}) => ({ labels: [], suggestedLabels: [], dismissedLabels: [], updatedAt: "t0", ...overrides }) as never;

function page(messages: InboxMessageListItem[], counts: Record<string, number>, unreadCounts: Record<string, number>): InboxPage {
  return { messages, counts: { ...emptyInboxCounts(), ...counts }, unreadCounts: { ...emptyInboxCounts(), ...unreadCounts },
    hasPinned: false, hasUnpinned: false } as unknown as InboxPage;
}

const allStatuses = Object.keys(emptyInboxCounts()) as BulkReadContext["allStatuses"];
const context = (overrides: Partial<BulkReadContext>): BulkReadContext => ({
  selection: { mode: "ids", ids: new Set() }, markUnread: false, viewStatuses: ["important"], allStatuses, ...overrides,
});

describe("which deliveries a read change reaches", () => {
  it("is the message itself when it has no copies", () => {
    const one = message("a");
    expect(readTargets(one)).toEqual([one]);
  });

  it("is every copy, each carrying the message's fields, and an unread copy has not been opened", () => {
    const grouped = message("a", { openedAt: "2026-11-02T00:00:00.000Z", deliveryCopies: [
      { id: "a1", accountId: "x", isUnread: true, workflowState: "important" },
      { id: "a2", accountId: "y", isUnread: false, workflowState: "waiting" },
    ] });
    const [first, second] = readTargets(grouped);
    expect(first).toMatchObject({ id: "a1", isUnread: true, openedAt: undefined, deliveryCopies: undefined, subject: "a" });
    expect(second).toMatchObject({ id: "a2", isUnread: false, openedAt: "2026-11-02T00:00:00.000Z", workflowState: "waiting" });
  });
});

describe("bulk selection and results", () => {
  it("includes the listed ids, or everything except the excluded ids for a whole-query selection", () => {
    expect(bulkSelectionIncludes({ mode: "ids", ids: new Set(["a"]) }, "a")).toBe(true);
    expect(bulkSelectionIncludes({ mode: "ids", ids: new Set(["a"]) }, "b")).toBe(false);
    expect(bulkSelectionIncludes({ mode: "query", excludedIds: new Set(["a"]) }, "a")).toBe(false);
    expect(bulkSelectionIncludes({ mode: "query", excludedIds: new Set(["a"]) }, "b")).toBe(true);
  });

  it("counts both errors and skipped messages as not updated", () => {
    expect(notUpdatedMessageIds({ errors: [{ messageId: "a" }], skipped: ["b"] })).toEqual(new Set(["a", "b"]));
    expect(notUpdatedMessageIds({})).toEqual(new Set());
  });
});

describe("where the selection goes", () => {
  const list = ["a", "b", "c"].map(id => message(id));

  it("stays when the selected message is not removed, or nothing is selected", () => {
    expect(selectionAfterRemoval(list, "a", new Set(["b"]))).toBe("a");
    expect(selectionAfterRemoval(list, null, new Set(["a"]))).toBeNull();
  });

  it("moves to the first message that stays, or to nothing when none does", () => {
    expect(selectionAfterRemoval(list, "a", new Set(["a", "b"]))).toBe("c");
    expect(selectionAfterRemoval(list, "a", new Set(["a", "b", "c"]))).toBeNull();
  });

  it("moves to the row after a row that drops out in place, else the row before, else nothing", () => {
    expect(neighbourSelection(list, "a")).toBe("b");
    expect(neighbourSelection(list, "c")).toBe("b");
    expect(neighbourSelection([message("only")], "only")).toBeNull();
  });
});

describe("category unread counts", () => {
  const labels = [
    { id: "l1", counts: { unread: 3 } }, { id: "l2", counts: { unread: 5 } }, { id: "l3", counts: { unread: 7 } },
  ] as unknown as EmailLabelWithCounts[];

  it("moves only the categories the message carries as applied", () => {
    const carrying = message("a", { triage: triage({ labels: [
      { id: "l1", assignmentState: "applied" }, { id: "l2" }, { id: "l3", assignmentState: "suggested" },
    ] }) });
    expect(adjustCategoryUnread(labels, carrying, -1).map(label => label.counts.unread)).toEqual([2, 4, 7]);
  });

  it("returns the same list when the message carries no applied category", () => {
    expect(adjustCategoryUnread(labels, message("a", { triage: triage() }), 1)).toBe(labels);
  });
});

describe("merging a saved message into a row", () => {
  it("takes the new status, timestamp and triage after a command, and keeps the row's own labels", () => {
    const current = message("a", { workflowState: "important", updatedAt: "old",
      triage: triage({ labels: [{ id: "mine" }], suggestedLabels: [{ id: "s" }] }) });
    const updated = message("a", { workflowState: "waiting", updatedAt: "new",
      triage: triage({ labels: [{ id: "theirs" }], updatedAt: "t1", confidence: 0.9 }) });
    const merged = reconcileCommandResult(current, updated, "head");
    expect(merged).toMatchObject({ conversationHeadId: "head", workflowState: "waiting", updatedAt: "new" });
    expect(merged.triage).toMatchObject({ labels: [{ id: "mine" }], suggestedLabels: [{ id: "s" }], updatedAt: "t1", confidence: 0.9 });
  });

  it("takes the saved labels after a label change, and a conversation member keeps its own timestamp", () => {
    const saved = message("a", { triage: triage({ labels: [{ id: "new" }], updatedAt: "saved-at" }) });
    const head = message("a", { triage: triage({ labels: [{ id: "old" }], updatedAt: "head-at" }) });
    const member = message("b", { conversationHeadId: "a", triage: triage({ labels: [{ id: "old" }], updatedAt: "member-at" }) });
    expect(reconcileSavedLabels(head, saved)).toMatchObject({ updatedAt: "saved-at", triage: { labels: [{ id: "new" }], updatedAt: "saved-at" } });
    expect(reconcileSavedLabels(member, saved)).toMatchObject({ updatedAt: "member-at", triage: { labels: [{ id: "new" }], updatedAt: "member-at" } });
  });
});

describe("a bulk read change on a cached page", () => {
  const rows = () => [
    message("a", { isUnread: true }), message("b", { isUnread: true }), message("c", { isUnread: false }), message("d", { isUnread: true, workflowState: "waiting" }),
  ];

  it("marks the selected unread rows read and lowers each status's unread count by the rows it changed", () => {
    const delta = emptyInboxCounts();
    const result = applyBulkReadToPage(page(rows(), { important: 3, waiting: 1 }, { important: 2, waiting: 1 }), true,
      context({ selection: { mode: "ids", ids: new Set(["a", "c", "d"]) } }), delta, "opened");
    expect(result.messages.map(m => [m.id, m.isUnread])).toEqual([["a", false], ["b", true], ["c", false], ["d", false]]);
    expect(result.messages[0].openedAt).toBe("opened");
    expect(result.unreadCounts).toMatchObject({ important: 1, waiting: 0 });
    expect(delta).toMatchObject({ important: -1, waiting: -1 });
  });

  it("raises the counts for rows marked unread, and never lets a count go below zero", () => {
    const delta = emptyInboxCounts();
    const result = applyBulkReadToPage(page(rows(), { important: 3 }, { important: 2 }), true,
      context({ markUnread: true, selection: { mode: "ids", ids: new Set(["c"]) } }), delta, undefined);
    expect(result.messages[2]).toMatchObject({ isUnread: true, openedAt: undefined });
    expect(result.unreadCounts.important).toBe(3);
    expect(delta.important).toBe(1);
    const drained = applyBulkReadToPage(page(rows(), { important: 3 }, { important: 0 }), false,
      context({ selection: { mode: "ids", ids: new Set(["a"]) } }), emptyInboxCounts(), "opened");
    expect(drained.unreadCounts.important).toBe(0);
  });

  it("leaves a page that is not the active one out of the navigation change", () => {
    const delta = emptyInboxCounts();
    applyBulkReadToPage(page(rows(), { important: 3 }, { important: 2 }), false,
      context({ selection: { mode: "ids", ids: new Set(["a"]) } }), delta, "opened");
    expect(delta).toEqual(emptyInboxCounts());
  });

  it("for a whole-query read selection, leaves only the excluded unread rows unread", () => {
    const result = applyBulkReadToPage(page(rows(), { important: 40 }, { important: 30 }), true,
      context({ selection: { mode: "query", excludedIds: new Set(["b"]) } }), emptyInboxCounts(), "opened");
    expect(result.unreadCounts.important).toBe(1);
  });

  it("for a whole-query unread selection, counts everything except the excluded read rows", () => {
    const result = applyBulkReadToPage(page(rows(), { important: 40 }, { important: 30 }), true,
      context({ markUnread: true, selection: { mode: "query", excludedIds: new Set(["a", "c"]) } }), emptyInboxCounts(), undefined);
    // 40 total, minus the 2 excluded rows, plus the 1 excluded row that was already unread.
    expect(result.unreadCounts.important).toBe(39);
  });
});

describe("navigation counts after a bulk read change", () => {
  const before = page([message("a"), message("b", { isUnread: false }), message("c")], { important: 10 }, { important: 6 });

  it("adds the change to the loaded rows and clamps at zero", () => {
    const current = { ...emptyInboxCounts(), important: 1, waiting: 4 };
    const next = navigationCountsAfterBulkRead(current, { ...emptyInboxCounts(), important: -3, waiting: 2 }, before,
      context({ selection: { mode: "ids", ids: new Set(["a"]) } }));
    expect(next).toMatchObject({ important: 0, waiting: 6 });
  });

  it("works a whole-query read change out from the page totals, not the loaded rows", () => {
    // 10 in view, 6 unread; excluding the unread row "c" leaves 9 selected, 5 of them unread.
    const next = navigationCountsAfterBulkRead({ ...emptyInboxCounts(), important: 6 }, emptyInboxCounts(), before,
      context({ selection: { mode: "query", excludedIds: new Set(["c"]) } }));
    expect(next.important).toBe(1);
  });

  it("works a whole-query unread change out the same way", () => {
    // 9 selected, 5 unread, so 4 read ones become unread.
    const next = navigationCountsAfterBulkRead({ ...emptyInboxCounts(), important: 6 }, emptyInboxCounts(), before,
      context({ markUnread: true, selection: { mode: "query", excludedIds: new Set(["c"]) } }));
    expect(next.important).toBe(10);
  });
});

describe("drafts on an open message and the conversation shown with it", () => {
  const draft = (id: string, overrides: Partial<PendingEmailDraft> = {}) => ({
    id, subject: "Re: Plan", state: "pending", suggestedReply: "Original reply", toEmail: "a@example.com",
    updatedAt: "2026-11-02T00:00:00.000Z", ...overrides }) as PendingEmailDraft;
  const threadDraft = (id: string) => ({ kind: "draft", id, subject: "old", state: "pending", bodyText: "old body", occurredAt: "old" });
  const incoming = { kind: "message", id: "m1", subject: "Plan" };
  const detail = (overrides: Record<string, unknown> = {}) => ({
    ...message("m1"), drafts: [draft("d1")], thread: [incoming, threadDraft("d1"), threadDraft("other")], ...overrides,
  }) as unknown as InboxMessageDetail;

  it("rewrites the thread entry of a draft that changed from the updated draft", () => {
    const result = reconcileMessageDrafts(detail(), current => ({
      ...current, drafts: [draft("d1", { suggestedReply: "Edited reply", subject: "Re: New", state: "sending", updatedAt: "2026-11-03T00:00:00.000Z" })],
    } as InboxMessageDetail));
    expect(result.thread![1]).toMatchObject({ id: "d1", subject: "Re: New", state: "sending", bodyText: "Edited reply",
      toEmails: ["a@example.com"], occurredAt: "2026-11-03T00:00:00.000Z" });
    expect(result.thread![1]).toHaveProperty("bodyHtml", undefined);
  });

  it("uses the draft's recipient list when it has one", () => {
    const result = reconcileMessageDrafts(detail(), current => ({
      ...current, drafts: [draft("d1", { toEmails: ["x@example.com", "y@example.com"] })],
    } as InboxMessageDetail));
    expect(result.thread![1]).toMatchObject({ toEmails: ["x@example.com", "y@example.com"] });
  });

  it("drops the thread entry of a draft that is gone, and leaves other entries and other messages' drafts alone", () => {
    const result = reconcileMessageDrafts(detail(), current => ({ ...current, drafts: [], draft: undefined } as InboxMessageDetail));
    expect(result.thread!.map(item => item.id)).toEqual(["m1", "other"]);
  });

  it("applies the same changes to the conversation's messages, and adds no conversation when there is none", () => {
    const withConversation = detail({ conversation: { messages: [incoming, threadDraft("d1")] } });
    const result = reconcileMessageDrafts(withConversation, current => ({ ...current, drafts: [] } as InboxMessageDetail));
    expect(result.conversation!.messages.map(item => item.id)).toEqual(["m1"]);
    expect(reconcileMessageDrafts(detail(), current => current)).not.toHaveProperty("conversation");
  });
});
