import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mirror: vi.fn(async (_owner: string, messages: Array<{ id: string }>) => new Set(messages.map(({ id }) => id))),
  operations: [] as Array<{ source: string; method: string; args: unknown[] }>,
  updatedRows: [{ id: "message-1" }, { id: "message-2" }] as Array<{ id: string }>,
  scopedMessageIds: [] as string[]
}));
vi.mock("./mail-actions", () => ({ mirrorBulkAccountReadState: mocks.mirror }));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => {
    return {
      rpc: (name: string, args: unknown) => {
        mocks.operations.push({ source: "admin", method: "rpc", args: [name, args] });
        const builder: Record<string, unknown> = {};
        let start = 0;
        let end = 999;
        for (const method of ["select", "eq", "in", "is", "not", "contains", "or", "order", "range"]) {
          builder[method] = (...methodArgs: unknown[]) => {
            mocks.operations.push({ source: "rpc:" + name, method, args: methodArgs });
            if (method === "range") {
              start = methodArgs[0] as number;
              end = methodArgs[1] as number;
            }
            return builder;
          };
        }
        builder.then = (resolve: (value: unknown) => unknown) =>
          Promise.resolve({
            data: mocks.scopedMessageIds.slice(start, end + 1).map((id) => ({ id })),
            error: null
          }).then(resolve);
        return builder;
      },
      from: (table: string) => {
        mocks.operations.push({ source: "admin", method: "from", args: [table] });
        const builder: Record<string, unknown> = {};
        let idFilter: string[] | undefined;
        for (const method of ["update", "eq", "in", "is", "not", "contains", "or", "select"]) {
          builder[method] = (...args: unknown[]) => {
            mocks.operations.push({ source: table, method, args });
            if (method === "in" && args[0] === "id" && Array.isArray(args[1])) {
              idFilter = args[1] as string[];
            }
            return builder;
          };
        }
        builder.then = (resolve: (value: unknown) => unknown) => {
          const data = idFilter
                ? idFilter.map((id) => ({ id }))
                : mocks.updatedRows;
          return Promise.resolve({ data, error: null }).then(resolve);
        };
        return builder;
      }
    };
  }
}));

import { applyBulkEmailMessageAction } from "./email-commands";
import { encodeEmailSearch } from "@/lib/email-search";

describe("applyBulkEmailMessageAction query read selection", () => {
  it("resolves advanced search through the same exact predicate, without attachment truncation", async () => {
    const spec = { text: "合同", fileType: "pdf" as const };
    await applyBulkEmailMessageAction("owner", { action: "mark_read", selection: { mode: "query", query: { workflows: ["important"], category: ["clients"], priority: "all", flag: "all", flagged: false, unread: false, sort: "newest", q: encodeEmailSearch(spec) }, excludedMessageIds: ["excluded-1", "excluded-2"] } });
    expect(mocks.operations).toContainEqual({ source: "admin", method: "rpc", args: ["om_search_inbox_messages", { p_user_id: "owner", p_workflows: ["important"], p_categories: ["clients"], p_spec: spec }] });
    expect(mocks.operations.some(entry => entry.method === "from" && entry.args[0] === "email_attachments")).toBe(false);
    expect(mocks.operations).toContainEqual({ source: "email_messages", method: "in", args: ["id", ["message-1", "message-2"]] });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("processes all 810 matching messages in bounded mirror batches", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    mocks.scopedMessageIds = Array.from({ length: 810 }, (_, index) => `message-${index}`);
    mocks.mirror.mockClear();

    const result = await applyBulkEmailMessageAction("owner", {
      action: "mark_read",
      selection: {
        mode: "query",
        query: { accountIds: ["a", "b"], workflows: [], category: [], priority: "all", flag: "all", flagged: false, unread: false, sort: "newest", q: "" },
        excludedMessageIds: []
      }
    });

    expect(result.updatedCount).toBe(810);
    expect(new Set(result.updated).size).toBe(810);
    expect(mocks.mirror.mock.calls.map(([, batch]) => batch.length)).toEqual([
      100, 100, 100, 100, 100, 100, 100, 100, 10
    ]);
  });
  it("applies the account union before resolving any all-matching message IDs", async () => {
    const accountIds=["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"];
    mocks.operations.length=0;
    mocks.scopedMessageIds=["message-1"];
    await applyBulkEmailMessageAction("owner",{action:"mark_read",selection:{mode:"query",query:{accountIds,workflows:[],category:[],priority:"all",flag:"all",flagged:false,unread:false,sort:"newest",q:""},excludedMessageIds:[]}});
    expect(mocks.operations).toContainEqual({source:"rpc:om_inbox_scoped_messages",method:"in",args:["account_id",accountIds]});
    expect(mocks.operations).toContainEqual({source:"rpc:om_inbox_scoped_messages",method:"eq",args:["direction","incoming"]});
  });
  beforeEach(() => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    mocks.operations.length = 0;
    mocks.scopedMessageIds = ["message-1", "message-2", "excluded-1", "excluded-2"];
  });

  it("performs one tenant-scoped set update with workflow filters and exclusions", async () => {
    const result = await applyBulkEmailMessageAction("tenant-1", {
      action: "mark_read",
      selection: {
        mode: "query",
        query: { workflows: ["fyi", "important"], category: [], priority: "high", flag: "risk", flagged: false, unread: false, sort: "newest", q: "" },
        excludedMessageIds: ["excluded-1", "excluded-2"]
      }
    });

    expect(mocks.operations.filter((operation) => operation.method === "update")).toHaveLength(1);
    expect(mocks.operations).toContainEqual({
      source: "admin",
      method: "rpc",
      args: ["om_inbox_scoped_messages", {
        p_user_id: "tenant-1",
        p_workflows: ["fyi", "important", "waiting"],
        p_categories: []
      }]
    });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "eq", args: ["triage_priority", "high"] });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "contains", args: ["triage_flags", ["risk"]] });
    expect(mocks.operations).toContainEqual({ source: "email_messages", method: "in", args: ["id", ["message-1", "message-2"]] });
    expect(mocks.operations).toContainEqual({ source: "email_messages", method: "is", args: ["opened_at", null] });
    expect(result).toEqual({ updatedCount: 2, updated: ["message-1", "message-2"], skipped: [], errors: [] });
  });

  it("composes query read selection with the user Flagged marker", async () => {
    await applyBulkEmailMessageAction("tenant-1", {
      action: "mark_unread",
      selection: {
        mode: "query",
        query: { workflows: ["important"], category: [], priority: "all", flag: "all", flagged: true, unread: true, sort: "newest", q: "" },
        excludedMessageIds: []
      }
    });

    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "not", args: ["user_flagged_at", "is", null] });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_inbox_scoped_messages", method: "is", args: ["opened_at", null] });
  });

  it("chunks broad category read-state updates and merges returned IDs without duplicates", async () => {
    mocks.scopedMessageIds = Array.from({ length: 250 }, (_, index) =>
      "00000000-0000-4000-8000-" + String(index).padStart(12, "0")
    );

    const result = await applyBulkEmailMessageAction("tenant-1", {
      action: "mark_read",
      selection: {
        mode: "query",
        query: {
          workflows: ["suggestions", "important"],
          category: ["broad-category"],
          priority: "all",
          flag: "all",
          flagged: false,
          unread: false,
          sort: "newest",
          q: ""
        },
        excludedMessageIds: []
      }
    });

    const idChunks = mocks.operations
      .filter((operation) => operation.method === "in" && operation.args[0] === "id" && Array.isArray(operation.args[1]))
      .map((operation) => operation.args[1] as string[])
      .filter((ids) => ids.length > 1 && ids.every((id) => typeof id === "string"));
    expect(idChunks.map((ids) => ids.length)).toEqual([100, 100, 50]);
    expect(result.updatedCount).toBe(250);
    expect(new Set(result.updated).size).toBe(250);
  });
});

describe("all-matching read selection in the Snoozed and Muted views", () => {
  const base = { workflows: ["suggestions", "important", "waiting", "fyi", "done"] as never[], category: [], priority: "all" as const, flag: "all" as const, flagged: false, unread: false, sort: "newest" as const, q: "", conversations: true, includeOutgoing: true };
  beforeEach(() => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    mocks.operations.length = 0;
    mocks.scopedMessageIds = ["message-1"];
  });

  it("selects only snoozed conversations, as the Snoozed list does", async () => {
    await applyBulkEmailMessageAction("owner", { action: "mark_read", selection: { mode: "query", query: { ...base, snoozed: true }, excludedMessageIds: [] } });
    const rpc = mocks.operations.find(entry => entry.method === "rpc");
    expect(rpc?.args[0]).toBe("om_conversation_inbox_messages");
    expect(rpc?.args[1]).toMatchObject({ p_spec: { snoozed: true } });
  });

  it("selects only muted conversations, as the Muted list does", async () => {
    await applyBulkEmailMessageAction("owner", { action: "mark_read", selection: { mode: "query", query: { ...base, muted: true }, excludedMessageIds: [] } });
    expect(mocks.operations).toContainEqual({ source: "rpc:om_conversation_inbox_messages", method: "not", args: ["user_muted_at", "is", null] });
  });
});
