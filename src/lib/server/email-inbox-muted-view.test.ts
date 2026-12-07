// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { method: string; args: unknown[] };
const calls = vi.hoisted(() => ({ list: [] as Call[] }));

/** A query-builder stand-in: records every call and resolves to an empty page. */
function builder(): unknown {
  const target = {};
  const proxy: unknown = new Proxy(target, {
    get(_target, method: string) {
      if (method === "then") return (resolve: (value: unknown) => void) => resolve({ data: [], error: null, count: 0 });
      return (...args: unknown[]) => {
        calls.list.push({ method, args });
        return proxy;
      };
    },
  });
  return proxy;
}

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => builder() }));

import { createInboxScopedEmailMessagesQuery, listInboxMessages } from "./email-inbox-projection";

beforeEach(() => { calls.list = []; });

const rpcNames = () => calls.list.filter(call => call.method === "rpc").map(call => call.args[0]);
const mutedFilter = (call: Call) => call.method === "not" && call.args[0] === "user_muted_at" && call.args[1] === "is" && call.args[2] === null;

describe("the Muted view query", () => {
  it("keeps only conversations whose head carries the mute marker", () => {
    createInboxScopedEmailMessagesQuery("u1", ["done"], [], builder() as never, "", true, false, true);
    expect(rpcNames()).toEqual(["om_conversation_inbox_messages"]);
    expect(calls.list.some(mutedFilter)).toBe(true);
  });

  it("adds no mute filter to other conversation lists", () => {
    createInboxScopedEmailMessagesQuery("u1", ["done"], [], builder() as never, "", true, false, false);
    expect(calls.list.some(mutedFilter)).toBe(false);
  });

  it("skips the first-page function, which has no mute filter, and filters the paged rows", async () => {
    await listInboxMessages("u1", { conversations: true, muted: true, includeCounts: false, workflows: ["suggestions", "done"] });
    expect(rpcNames()).not.toContain("om_conversation_inbox_first_page");
    expect(rpcNames()).toContain("om_conversation_inbox_messages");
    expect(calls.list.some(mutedFilter)).toBe(true);
  });

  it("still uses the first-page function for an ordinary conversation list", async () => {
    // The stand-in returns no page object, so the call fails after the query; only the query matters here.
    await listInboxMessages("u1", { conversations: true, includeCounts: false, workflows: ["suggestions"] }).catch(() => undefined);
    expect(rpcNames()).toContain("om_conversation_inbox_first_page");
  });
});
