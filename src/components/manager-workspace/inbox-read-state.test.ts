import { describe, expect, it } from "vitest";
import { InboxReadState } from "./inbox-read-state";
import { emptyInboxCounts, type InboxPage } from "./inbox-cache";
import type { InboxMessageListItem } from "@/lib/types";
const message = (id: string): InboxMessageListItem => ({ id, isUnread: true, workflowState: "suggestions" } as InboxMessageListItem);
const page = (): InboxPage => ({ messages: [message("a"), message("b")], counts: emptyInboxCounts(), unreadCounts: { ...emptyInboxCounts(), suggestions: 2 }, hasPinned: false, hasUnpinned: true });
describe("opened rows in an unread-only view", () => {
 const rows = (...ids: string[]): InboxPage => ({ ...page(), messages: ids.map(message) });
 it("puts an opened row back at its place when a refresh drops it, shown as read", () => {
  const state = new InboxReadState();
  state.retainOpened("b", "unread");
  const kept = state.keepOpenedRows(rows("a", "b", "c"), rows("a", "c"), "unread");
  expect(kept.messages.map(m => m.id)).toEqual(["a", "b", "c"]);
  expect(kept.messages[1].isUnread).toBe(false);
 });
 it("does not duplicate a row the refresh still returns, and leaves other rows alone", () => {
  const state = new InboxReadState();
  state.retainOpened("b", "unread");
  const next = rows("a", "b");
  expect(state.keepOpenedRows(rows("a", "b"), next, "unread")).toBe(next);
  expect(state.keepOpenedRows(rows("a", "b", "c"), rows("a", "b"), "unread").messages.map(m => m.id)).toEqual(["a", "b"]);
 });
 it("drops retained rows once the view changes", () => {
  const state = new InboxReadState();
  state.retainOpened("b", "unread");
  const next = rows("a");
  expect(state.keepOpenedRows(rows("a", "b"), next, "other")).toBe(next);
  expect(state.keepOpenedRows(rows("a", "b"), next, "unread")).toBe(next);
 });
 it("starts over when a different view opens a row", () => {
  const state = new InboxReadState();
  state.retainOpened("b", "unread");
  state.retainOpened("c", "unread:flagged");
  expect(state.keepOpenedRows(rows("a", "b", "c"), rows("a"), "unread:flagged").messages.map(m => m.id)).toEqual(["a", "c"]);
 });
});
describe("Inbox read state", () => {
 it("applies count deltas once and rolls back only the failed message", () => {
  const state = new InboxReadState();
  const a = state.begin(message("a"), false);
  const b = state.begin(message("b"), false);
  const optimistic = state.reconcile(page());
  expect(optimistic.unreadCounts.suggestions).toBe(0);
  expect(state.reconcile(optimistic).unreadCounts.suggestions).toBe(0);
  state.settle(b, true);
  state.settle(a, false);
  const rolledBack = state.reconcile(optimistic);
  expect(rolledBack.messages.map(m => m.isUnread)).toEqual([true, false]);
  expect(rolledBack.unreadCounts.suggestions).toBe(1);
 });
 it("ignores an old mutation's settlement after explicit unread supersedes it", () => {
  const state = new InboxReadState();
  const opened = state.begin(message("a"), false);
  const unread = state.begin({ ...message("a"), isUnread: false }, true);
  expect(state.settle(opened, true)).toBe(false);
  expect(state.mutations.get("a")).toBe(unread);
  expect(state.reconcile(page()).messages[0].isUnread).toBe(true);
 });
 it("protects a save until a post-save response confirms it, then accepts external changes", () => {
  const state = new InboxReadState();
  const opened = state.begin(message("a"), false);
  const oldRevision = state.revision;
  state.settle(opened, true, "saved-at");
  expect(state.reconcile(page(), true, oldRevision).messages[0].isUnread).toBe(false);
  const confirmed = page(); confirmed.messages[0] = { ...confirmed.messages[0], isUnread: false };
  state.reconcile(confirmed, true, state.revision);
  expect(state.mutations.has("a")).toBe(false);
  expect(state.reconcile(page(), true, state.revision).messages[0].isUnread).toBe(true);
 });
});

it("reconciles off-page delivery metadata, rolls back failure and retires confirmed saves", () => {
 const state = new InboxReadState();
 const input = page();
 input.messages[0].deliveryCopies = [{ id: "off-page", accountId: "other", isUnread: true, workflowState: "suggestions" }];
 const failed = state.begin(message("off-page"), false);
 const optimistic = state.reconcile(input);
 expect(optimistic.messages[0].deliveryCopies?.[0].isUnread).toBe(false);
 expect(input.messages[0].deliveryCopies?.[0].isUnread).toBe(true);
 state.settle(failed, false);
 expect(state.reconcile(optimistic).messages[0].deliveryCopies?.[0].isUnread).toBe(true);
 const saved = state.begin(message("off-page"), false);
 state.settle(saved, true);
 expect(state.reconcile(input, true, state.revision - 1).messages[0].deliveryCopies?.[0].isUnread).toBe(false);
 const fresh = structuredClone(input);
 fresh.messages[0].deliveryCopies![0].isUnread = false;
 state.reconcile(fresh, true, state.revision);
 expect(state.mutations.has("off-page")).toBe(false);
 expect(state.reconcile(input, true, state.revision).messages[0].deliveryCopies?.[0].isUnread).toBe(true);
});