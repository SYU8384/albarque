import { beforeEach, describe, expect, it } from "vitest";
import { InboxPageStore } from "./inbox-page-store";
import {
  clearInboxCacheForUser,
  defaultInboxQuery,
  getCachedInboxPage,
  inboxCacheKey,
  emptyInboxCounts,
  type InboxPage,
} from "../inbox-cache";
import type { InboxMessageListItem } from "@/lib/types";

const USER = "store-test-user";

function message(id: string, overrides: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return {
    id,
    sender: "Sender <sender@example.com>",
    subject: `Subject ${id}`,
    preview: "",
    receivedAt: "2026-10-01T00:00:00.000Z",
    workflowState: "suggestions",
    priority: "normal",
    isUnread: true,
    labels: [],
    ...overrides,
  } as InboxMessageListItem;
}

function page(messages: InboxMessageListItem[], overrides: Partial<InboxPage> = {}): InboxPage {
  return {
    messages,
    counts: { ...emptyInboxCounts(), suggestions: messages.length },
    unreadCounts: { ...emptyInboxCounts(), suggestions: messages.length },
    hasPinned: messages.some((m) => m.isPinned === true),
    hasUnpinned: messages.some((m) => m.isPinned !== true),
    ...overrides,
  } as InboxPage;
}

function makeHost(initialMessages: InboxMessageListItem[], query = defaultInboxQuery()) {
  const host = {
    userId: USER,
    page: page(initialMessages),
    getActiveQuery: () => query,
    getActivePage: () => host.page,
    commitActivePage(next: InboxPage | ((current: InboxPage) => InboxPage)) {
      host.page = typeof next === "function" ? next(host.page) : next;
    },
  };
  return host;
}

describe("InboxPageStore", () => {
  beforeEach(() => {
    clearInboxCacheForUser(USER);
  });

  it("keeps the active page when an optimistic mutation fails after switching queries", () => {
    let query = defaultInboxQuery(["suggestions"]);
    const host = makeHost([message("a")], query);
    host.getActiveQuery = () => query;
    const store = new InboxPageStore(host);
    const snapshot = store.snapshot();
    store.removeMessages(["a"]);

    query = defaultInboxQuery(["important"]);
    host.page = page([message("b")]);
    expect(store.restore(snapshot)).toBe(false);
    expect(host.page.messages.map(item => item.id)).toEqual(["b"]);
    expect(store.getPage(inboxCacheKey(defaultInboxQuery(["suggestions"])))).toBeUndefined();
  });

  it("reconciles a marker update across the active page and every cached page without touching read state", () => {
    const host = makeHost([
      message("a", { isUnread: true, openedAt: "2026-10-02T00:00:00.000Z" }),
      message("b"),
    ]);
    const store = new InboxPageStore(host);
    const otherQuery = defaultInboxQuery(["important"]);
    store.rememberPage(inboxCacheKey(otherQuery), page([message("a")]));

    store.reconcileMarkerMessage(message("a", { isPinned: true, isUnread: false }));

    const activeA = host.page.messages.find((m) => m.id === "a")!;
    expect(activeA.isPinned).toBe(true);
    // Read state survives the reconciliation.
    expect(activeA.isUnread).toBe(true);
    expect(activeA.openedAt).toBe("2026-10-02T00:00:00.000Z");
    // Pinned message moves first.
    expect(host.page.messages[0].id).toBe("a");
    expect(host.page.hasPinned).toBe(true);
    // Non-active cached pages are reconciled too.
    expect(store.getPage(inboxCacheKey(otherQuery))!.messages[0].isPinned).toBe(true);
  });

  it("evicts an unflagged message from the flagged view and drops stale flagged cache variants", () => {
    const flaggedQuery = { ...defaultInboxQuery(), flagged: true };
    const host = makeHost([message("a", { isFlagged: true }), message("b")], flaggedQuery);
    const store = new InboxPageStore(host);
    // A stale flagged variant sitting in the in-memory cache (different sort,
    // so it is not the active key).
    const staleFlaggedQuery = { ...defaultInboxQuery(), flagged: true, sort: "priority" as const };
    const staleKey = inboxCacheKey(staleFlaggedQuery);
    expect(staleKey.split("|")[4]).toBe("flagged");
    store.rememberPage(staleKey, page([message("a")]));

    store.applyMarkerCommand(message("a", { isFlagged: true }), "unflag");

    expect(host.page.messages.map((m) => m.id)).toEqual(["b"]);
    expect(host.page.counts.suggestions).toBe(1);
    expect(store.getPage(staleKey)).toBeUndefined();
    // The next active page is persisted for instant revisits.
    expect(getCachedInboxPage(USER, flaggedQuery)?.messages.map((m) => m.id)).toEqual(["b"]);
  });

  it("keeps the active flagged-variant page out of the in-memory drop rule when unflagging outside the flagged view", () => {
    const host = makeHost([message("a", { isFlagged: true })]);
    const store = new InboxPageStore(host);

    store.applyMarkerCommand(message("a", { isFlagged: true }), "unflag");

    // Not in a flagged view: the message stays, just unflagged.
    expect(host.page.messages).toHaveLength(1);
    expect(host.page.messages[0].isFlagged).toBe(false);
  });

  it("places a newly pinned message according to each cached query's sort", () => {
    const newest = message("new", {
      receivedAt: "2026-11-07T00:00:00Z",
      triage: { priority: "low" } as InboxMessageListItem["triage"],
    });
    const older = message("old", {
      receivedAt: "2026-10-30T00:00:00Z",
      isPinned: true,
      triage: { priority: "high" } as InboxMessageListItem["triage"],
    });
    const host = makeHost([older, newest]);
    const store = new InboxPageStore(host);
    const priorityKey = inboxCacheKey({ ...defaultInboxQuery(), sort: "priority" });
    store.rememberPage(priorityKey, page([older, newest]));

    store.applyMarkerCommand(newest, "pin");

    expect(host.page.messages.map(item => item.id)).toEqual(["new", "old"]);
    expect(store.getPage(priorityKey)?.messages.map(item => item.id)).toEqual(["old", "new"]);
    store.reconcileMarkerMessage({ ...newest, isPinned: true });
    expect(host.page.messages.map(item => item.id)).toEqual(["new", "old"]);
  });

  it("rolls back only the failed pin when another pin succeeds", () => {
    const failed = message("failed");
    const saved = message("saved");
    const host = makeHost([saved, failed]);
    const store = new InboxPageStore(host);

    store.applyMarkerCommand(failed, "pin");
    store.applyMarkerCommand(saved, "pin");
    store.reconcileMarkerMessage({ ...saved, isPinned: true });
    store.restorePin(failed);

    expect(host.page.messages.map(item => [item.id, item.isPinned])).toEqual([
      ["saved", true],
      ["failed", undefined],
    ]);
  });

  it("applies bulk pin across the active page and reorders pinned messages first", () => {
    const host = makeHost([message("a"), message("b"), message("c")]);
    const store = new InboxPageStore(host);

    store.applyBulkMarkerState("pin", ["c"]);

    expect(host.page.messages.map((m) => m.id)).toEqual(["c", "a", "b"]);
    expect(host.page.messages[0].isPinned).toBe(true);
  });

  it("stores draft edits as overrides and re-applies them to freshly loaded pages", () => {
    const withDraft = page([
      message("a", {
        drafts: [
          { id: "draft-1", suggestedReply: "old", state: "draft" },
        ],
      } as Partial<InboxMessageListItem>),
    ]);
    const host = makeHost([]);
    host.page = withDraft;
    const store = new InboxPageStore(host);

    store.updateDraft("draft-1", (draft) => ({ ...draft, suggestedReply: "new" }));

    const applied = store.applyDraftOverrides(
      page([
        message("a", {
          drafts: [{ id: "draft-1", suggestedReply: "stale", state: "draft" }],
        } as Partial<InboxMessageListItem>),
      ]),
    );
    const drafts = (applied.messages[0] as { drafts?: Array<{ suggestedReply: string }> }).drafts;
    expect(drafts?.[0]?.suggestedReply).toBe("new");
  });

  it("updates a draft from workspace state when it is not on any page", () => {
    const host = makeHost([]);
    const store = new InboxPageStore(host);

    store.updateDraft(
      "draft-9",
      (draft) => ({ ...draft, suggestedReply: "updated" }),
      { id: "draft-9", suggestedReply: "original", state: "draft" } as never,
    );

    expect(store.draftOverrides.get("draft-9")?.suggestedReply).toBe("updated");
  });

  it("removes a draft everywhere and hides it after collapse until reload", () => {
    const host = makeHost([
      message("a", {
        drafts: [{ id: "draft-1", suggestedReply: "x", state: "draft" }],
      } as Partial<InboxMessageListItem>),
    ]);
    const store = new InboxPageStore(host);

    store.removeDraft("draft-1", { collapse: true });

    const drafts = (host.page.messages[0] as { drafts?: unknown[] }).drafts;
    expect(drafts ?? []).toHaveLength(0);
    expect(store.collapsedDraftIds.has("draft-1")).toBe(true);
    const reapplied = store.applyDraftOverrides(
      page([
        message("a", {
          drafts: [{ id: "draft-1", suggestedReply: "x", state: "draft" }],
        } as Partial<InboxMessageListItem>),
      ]),
    );
    expect(
      (reapplied.messages[0] as { drafts?: unknown[] }).drafts ?? [],
    ).toHaveLength(0);
  });

  it("removes messages from the active page and in-memory cache without touching other persisted pages", () => {
    const host = makeHost([message("a"), message("b")]);
    const store = new InboxPageStore(host);
    const otherQuery = defaultInboxQuery(["important"]);
    store.rememberPage(inboxCacheKey(otherQuery), page([message("a")]));

    store.removeMessages(["a"]);

    expect(host.page.messages.map((m) => m.id)).toEqual(["b"]);
    expect(store.getPage(inboxCacheKey(otherQuery))!.messages).toHaveLength(0);
  });
});
