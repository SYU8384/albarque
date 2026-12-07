import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inboxQueryFilters, normalizeInboxQuery, serializeInboxQuery, type InboxQuery } from "@/lib/inbox-query";
import { encodeEmailSearch } from "@/lib/email-search";

const mocks = vi.hoisted(() => ({
  listInboxMessagesWithTiming: vi.fn(),
  applyBulkEmailMessageAction: vi.fn(),
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "u1", email: "u@x" }),
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/email-inbox-projection", () => ({
  listInboxMessagesWithTiming: mocks.listInboxMessagesWithTiming,
  listRoutedEmailMessages: vi.fn(),
}));
vi.mock("@/lib/server/email-commands", () => ({ applyBulkEmailMessageAction: mocks.applyBulkEmailMessageAction }));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: String(error) } }),
}));

import { GET as listMessages } from "./route";
import { POST as bulkAction } from "./bulk/route";

beforeEach(() => {
  mocks.listInboxMessagesWithTiming.mockReset().mockResolvedValue({ payload: { messages: [] }, timing: { query: 0, hydration: 0, counts: 0 } });
  mocks.applyBulkEmailMessageAction.mockReset().mockResolvedValue({ updatedCount: 0, updated: [], skipped: [], errors: [] });
});

const inbox = { conversations: true, includeOutgoing: true, workflows: ["suggestions", "important", "waiting", "fyi", "done"] } satisfies Partial<InboxQuery>;
const account = "11111111-1111-4111-8111-111111111111";

describe("select all matching", () => {
  it.each<[string, Partial<InboxQuery>]>([
    ["the Inbox", { ...inbox, workflows: ["important", "fyi"], category: ["clients", "!"] }],
    ["the Snoozed view", { ...inbox, snoozed: true }],
    ["the Muted view", { ...inbox, muted: true }],
    ["a filtered search", { ...inbox, accountId: account, priority: "high", flag: "vip", flagged: true, unread: true, q: encodeEmailSearch({ text: "invoice", fileType: "pdf" }), sort: "priority" }],
  ])("in %s selects with the same query the list shows", async (_view, input) => {
    const query = normalizeInboxQuery(input)!;
    await listMessages(new NextRequest(`http://localhost/api/email/messages?${serializeInboxQuery(query)}`));
    await bulkAction(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({ action: "mark_read", selection: { mode: "query", query, excludedMessageIds: [] } }),
    }) as never);

    const listed = mocks.listInboxMessagesWithTiming.mock.calls[0][1] as Record<string, unknown>;
    const { action: _action, sort: _sort, cursor: _cursor, includeCounts: _counts, limit: _limit, workQueue: _workQueue, ...listScope } = listed;
    const selected = mocks.applyBulkEmailMessageAction.mock.calls[0][1].selection.query as InboxQuery;
    expect(listScope).toEqual(inboxQueryFilters(selected));
    expect(listScope).toEqual(inboxQueryFilters(query));
  });
});
