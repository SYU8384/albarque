import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operations: [] as Array<{ source: string; method: string; args: unknown[] }>,
  broadMessageIds: Array.from({ length: 677 }, (_, index) =>
    "00000000-0000-4000-8000-" + String(index).padStart(12, "0")
  )
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => {
    const makeBuilder = (source: string, data: unknown[] = []) => {
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "neq", "in", "is", "not", "contains", "or", "order", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          mocks.operations.push({ source, method, args });
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve);
      return builder;
    };

    return {
      from: (table: string) => {
        mocks.operations.push({ source: "admin", method: "from", args: [table] });
        if (table === "email_labels") return makeBuilder(table, [{ id: "label-1" }]);
        if (table === "email_message_labels") {
          return makeBuilder(table, mocks.broadMessageIds.map((message_id) => ({ message_id })));
        }
        return makeBuilder(table);
      },
      rpc: (name: string, args: unknown) => {
        mocks.operations.push({ source: "admin", method: "rpc", args: [name, args] });
        if (name === "om_conversation_inbox_first_page") {
          return Promise.resolve({ data: { rows: [], hasPinned: false, hasUnpinned: false }, error: null });
        }
        if (name === "om_inbox_scoped_count_bundle") {
          return Promise.resolve({ data: {}, error: null });
        }
        return makeBuilder("rpc:" + name);
      }
    };
  }
}));

import { listInboxMessages, listRoutedEmailMessages } from "./email-inbox-projection";
import { encodeEmailSearch } from "@/lib/email-search";

describe("category-scoped email list queries", () => {
  beforeEach(() => {
    mocks.operations.length = 0;
  });
  it("uses the exact search root for both page and marker queries", async () => {
    const spec = { text: "合同", from: "alice", fileType: "pdf" as const };
    await listInboxMessages("owner", { workflows: ["important"], label: ["clients"], query: encodeEmailSearch(spec), includeCounts: false });
    const roots = mocks.operations.filter(entry => entry.method === "rpc");
    expect(roots.length).toBeGreaterThan(1);
    for (const root of roots) expect(root.args).toEqual(["om_search_inbox_messages", { p_user_id: "owner", p_workflows: ["important"], p_categories: ["clients"], p_spec: spec }]);
    expect(mocks.operations.some(entry => entry.method === "from" && entry.args[0] === "email_attachments")).toBe(false);
  });

  it("loads a filtered conversation page and its pin markers with one scoped RPC", async () => {
    const spec = { text: "合同", from: "alice", fileType: "pdf" as const };
    const accounts = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
    await expect(listInboxMessages("owner", {
      conversations: true,
      accountIds: accounts,
      workflows: ["important"],
      label: ["clients", "!hidden"],
      query: encodeEmailSearch(spec),
      priority: "high",
      flag: "deadline",
      unread: true,
      flagged: true,
      sort: "priority",
      limit: 50,
      includeCounts: false,
      includeOutgoing: true,
    })).resolves.toEqual({ messages: [], hasPinned: false, hasUnpinned: false });

    expect(mocks.operations.filter(operation => operation.method === "rpc").map(operation => operation.args))
      .toEqual([["om_conversation_inbox_first_page", {
        p_user: "owner",
        p_workflows: ["important"],
        p_categories: ["clients", "!hidden", "!!"],
        p_spec: spec,
        p_options: {
          accountIds: accounts, priority: "high", flag: "deadline", unread: true,
          flagged: true, sort: "priority", includeOutgoing: true,
        },
        p_limit: 51,
      }]]);
  });

  it("starts broad Inbox category unions from the tenant-scoped RPC without materializing message IDs", async () => {
    const categories = ["broad-category", "second-broad-category"];

    await listInboxMessages("tenant-1", {
      workflows: ["suggestions", "important"],
      label: categories,
      priority: "high",
      sort: "newest",
      limit: 50
    });

    expect(mocks.operations).toContainEqual({
      source: "admin",
      method: "rpc",
      args: ["om_inbox_scoped_messages", {
        p_user_id: "tenant-1",
        p_workflows: ["suggestions", "important"],
        p_categories: categories
      }]
    });
    expect(mocks.operations.some((operation) =>
      operation.method === "in"
      && operation.args[0] === "id"
      && Array.isArray(operation.args[1])
      && operation.args[1].length > 100
    )).toBe(false);
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "eq", args: ["triage_priority", "high"] });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "order", args: ["received_at", { ascending: false }] });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "limit", args: [51] });
    expect(mocks.operations.some((operation) =>
      operation.source === "rpc:om_inbox_scoped_messages"
      && operation.method === "eq"
      && operation.args[0] === "triage_queue"
    )).toBe(false);
  });

  it("uses empty arrays to request all visible Inbox mail", async () => {
    await listInboxMessages("tenant-1", { limit: 50 });

    expect(mocks.operations).toContainEqual({
      source: "admin",
      method: "rpc",
      args: ["om_inbox_scoped_messages", {
        p_user_id: "tenant-1",
        p_workflows: [],
        p_categories: []
      }]
    });
  });

  it("skips the count bundle for a count-free Inbox request while retaining marker metadata", async () => {
    await listInboxMessages("tenant-1", {
      workflows: ["important"],
      includeCounts: false,
      limit: 50
    });

    expect(mocks.operations.some((operation) =>
      operation.method === "rpc" && operation.args[0] === "om_inbox_scoped_count_bundle"
    )).toBe(false);
    expect(mocks.operations.filter((operation) =>
      operation.source === "admin"
      && operation.method === "rpc"
      && operation.args[0] === "om_inbox_scoped_messages"
    )).toHaveLength(2);
  });

  it("retains the wider candidate window when an action filter must fill the page after hydration", async () => {
    await listInboxMessages("tenant-1", {
      workflows: ["important"],
      action: "reply",
      limit: 50
    });

    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "limit", args: [201] });
  });
  it("starts routed-message category queries from the same RPC", async () => {
    await listRoutedEmailMessages("tenant-1", { label: ["q:waiting", "clients"] });

    expect(mocks.operations).toContainEqual({
      source: "admin",
      method: "rpc",
      args: ["om_inbox_category_messages", {
        p_user_id: "tenant-1",
        p_categories: ["q:waiting", "clients"]
      }]
    });
    expect(mocks.operations.some((operation) =>
      operation.method === "in"
      && operation.args[0] === "id"
      && Array.isArray(operation.args[1])
      && operation.args[1].length > 100
    )).toBe(false);
  });
});
