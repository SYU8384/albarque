import { describe, expect, it } from "vitest";
import { isCurrentInboxResponse, mergeInboxPage } from "./inbox-projection";
import type { InboxPage } from "./inbox-cache";

const page = (ids: string[], cursor?: string): InboxPage => ({
  messages: ids.map((id) => ({ id })) as InboxPage["messages"],
  counts: { suggestions: 0, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 },
  unreadCounts: { suggestions: 0, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 },
  hasPinned: false,
  hasUnpinned: true,
  nextCursor: cursor
});

describe("Inbox projection", () => {
  it("deduplicates continuation pages and rejects stale responses", () => {
    expect(mergeInboxPage(page(["a", "b"]), page(["b", "c"], "next")).messages.map((message) => message.id)).toEqual(["a", "b", "c"]);
    expect(isCurrentInboxResponse({ aborted: false, requestId: 2, activeRequestId: 2, responseQueryKey: "one", activeQueryKey: "one" })).toBe(true);
    expect(isCurrentInboxResponse({ aborted: false, requestId: 1, activeRequestId: 2, responseQueryKey: "one", activeQueryKey: "one" })).toBe(false);
  });
});
