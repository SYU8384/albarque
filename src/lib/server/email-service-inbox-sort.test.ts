import { describe, expect, it } from "vitest";
import type { EmailTriagePriority, InboxMessageListItem } from "@/lib/types";
import { decodeInboxCursor, encodeInboxCursor, isInboxMessageAfterCursor, sortInboxItems } from "./email-inbox-projection";

function makeInboxItem(id: string, priority: EmailTriagePriority, receivedAt: string, isPinned = false): InboxMessageListItem {
  return {
    id,
    isPinned,
    receivedAt,
    triage: { priority },
    subject: id
  } as InboxMessageListItem;
}

describe("sortInboxItems", () => {
  it("sorts newest-first by default", () => {
    const sorted = sortInboxItems([
      makeInboxItem("old-high", "high", "2026-07-01T00:00:00.000Z"),
      makeInboxItem("new-low", "low", "2026-07-03T00:00:00.000Z"),
      makeInboxItem("mid-medium", "medium", "2026-07-02T00:00:00.000Z")
    ], "newest");

    expect(sorted.map((item) => item.id)).toEqual(["new-low", "mid-medium", "old-high"]);
  });

  it("sorts priority-first with newest tie-breaking", () => {
    const sorted = sortInboxItems([
      makeInboxItem("new-low", "low", "2026-07-03T00:00:00.000Z"),
      makeInboxItem("old-high", "high", "2026-07-01T00:00:00.000Z"),
      makeInboxItem("new-high", "high", "2026-07-04T00:00:00.000Z"),
      makeInboxItem("mid-medium", "medium", "2026-07-02T00:00:00.000Z")
    ], "priority");

    expect(sorted.map((item) => item.id)).toEqual(["new-high", "old-high", "mid-medium", "new-low"]);
  });

  it.each(["newest", "priority"] as const)("keeps pinned messages first while preserving %s ordering within each section", (sort) => {
    const sorted = sortInboxItems([
      makeInboxItem("new-unpinned", "high", "2026-07-04T00:00:00.000Z"),
      makeInboxItem("old-pinned", "low", "2026-07-01T00:00:00.000Z", true),
      makeInboxItem("new-pinned", "high", "2026-07-03T00:00:00.000Z", true),
      makeInboxItem("old-unpinned", "low", "2026-07-02T00:00:00.000Z")
    ], sort);

    expect(sorted.map((item) => item.id)).toEqual([
      "new-pinned",
      "old-pinned",
      "new-unpinned",
      "old-unpinned"
    ]);
  });

  it("decodes legacy cursors as unpinned continuations", () => {
    const legacy = Buffer.from(JSON.stringify({
      sort: "newest",
      receivedAt: "2026-07-02T00:00:00.000Z",
      id: "legacy-id"
    })).toString("base64url");

    expect(decodeInboxCursor(legacy, "newest")).toMatchObject({ segment: "unpinned", id: "legacy-id" });
    expect(isInboxMessageAfterCursor(
      makeInboxItem("pinned", "high", "2026-07-01T00:00:00.000Z", true),
      legacy,
      "newest"
    )).toBe(false);
  });

  it.each(["newest", "priority"] as const)("traverses more than 50 %s-sorted messages without gaps or duplicates", (sort) => {
    const priorities: EmailTriagePriority[] = ["high", "medium", "low"];
    const source = Array.from({ length: 137 }, (_, index) => makeInboxItem(
      `message-${String(index).padStart(3, "0")}`,
      priorities[index % priorities.length],
      new Date(Date.UTC(2026, 6, 14, 0, 0, 0) - index * 60_000).toISOString(),
      index % 4 === 0
    ));
    const expected = sortInboxItems(source, sort);
    const traversed: InboxMessageListItem[] = [];
    let cursor: string | undefined;

    do {
      const candidates = cursor
        ? expected.filter((message) => isInboxMessageAfterCursor(message, cursor as string, sort))
        : expected;
      const page = candidates.slice(0, 50);
      traversed.push(...page);
      cursor = candidates.length > 50 && page.length > 0
        ? encodeInboxCursor(page[page.length - 1], sort)
        : undefined;
    } while (cursor);

    expect(traversed.map((message) => message.id)).toEqual(expected.map((message) => message.id));
    expect(new Set(traversed.map((message) => message.id)).size).toBe(source.length);
  });
});

it("resurfaces an overdue conversation without changing its displayed email date or skipping page rows", () => {
 const overdue = {...makeInboxItem("overdue", "medium", "2026-07-01T00:00:00.000Z"), conversationActivityAt:"2026-07-05T00:00:00.000Z"};
 const newer = makeInboxItem("newer", "medium", "2026-07-04T00:00:00.000Z");
 expect(sortInboxItems([newer,overdue],"newest").map(item=>item.id)).toEqual(["overdue","newer"]);
 expect(overdue.receivedAt).toBe("2026-07-01T00:00:00.000Z");
 const cursor=encodeInboxCursor(overdue,"newest");
 expect(isInboxMessageAfterCursor(newer,cursor,"newest")).toBe(true);
 expect(isInboxMessageAfterCursor(overdue,cursor,"newest")).toBe(false);
});
