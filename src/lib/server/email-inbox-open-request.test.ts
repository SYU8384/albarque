import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operations: [] as Array<{ table: string; method: string; args: unknown[] }>,
  head: {
    id: "head", user_id: "owner", account_id: null, provider: "gmail", direction: "incoming",
    sender: "Ben <ben@example.invalid>", recipients: [], cc: [], bcc: [], subject: "Re: Contract",
    text_body: "Thanks, looping in Ana.", received_at: "2026-11-11T09:00:00Z", triage_queue: "fyi",
    triage_disposition: "inbox", triage_priority: "low", triage_flags: [], triage_labels: [],
    triage_user_locked_fields: [], triage_reason: "", triage_summary: "", triage_suggested_action: "No action needed.",
    conversation_open_request_id: "earlier", conversation_activity_at: "2026-11-11T09:00:00Z",
  } as Record<string, unknown>,
  requests: [{
    id: "earlier", subject: "Contract", sender: "Ana <ana@example.invalid>", received_at: "2026-11-10T09:00:00Z",
    triage_queue: "needs_reply", triage_summary: "Ana needs the signed contract.", triage_suggested_action: "Reply with the signed contract",
  }] as Record<string, unknown>[],
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => {
    const makeBuilder = (table: string, data: unknown[] = []) => {
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "neq", "in", "is", "not", "contains", "or", "order", "limit", "gte", "lte"]) {
        builder[method] = (...args: unknown[]) => { mocks.operations.push({ table, method, args }); return builder; };
      }
      builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve);
      return builder;
    };
    return {
      from: (table: string) => makeBuilder(table, table === "email_messages" ? mocks.requests : []),
      rpc: (name: string) => name === "om_conversation_inbox_first_page"
        ? Promise.resolve({ data: { rows: [mocks.head], hasPinned: false, hasUnpinned: true }, error: null })
        : makeBuilder("rpc:" + name),
    };
  },
}));

import { listInboxMessages } from "./email-inbox-projection";

describe("conversation open requests in the Inbox list", () => {
  it("keeps the newest message on the row and names the earlier open request", async () => {
    const { messages } = await listInboxMessages("owner", { conversations: true, workflows: ["suggestions"], includeCounts: false });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: "head", subject: "Re: Contract", workflowState: "suggestions",
      openRequest: { messageId: "earlier", queue: "needs_reply", subject: "Contract", suggestedAction: "Reply with the signed contract" },
    });
    // The lookup is scoped to the owner and to the ids the projection returned.
    const lookup = mocks.operations.filter(entry => entry.table === "email_messages");
    expect(lookup).toContainEqual({ table: "email_messages", method: "eq", args: ["user_id", "owner"] });
    expect(lookup).toContainEqual({ table: "email_messages", method: "in", args: ["id", ["earlier"]] });
  });

  it("ignores a request that is no longer needs reply or to-do", async () => {
    mocks.requests[0].triage_queue = "fyi";
    const { messages } = await listInboxMessages("owner", { conversations: true, workflows: ["suggestions"], includeCounts: false });
    expect(messages[0].openRequest).toBeUndefined();
    expect(messages[0].workflowState).toBe("fyi");
  });
});
