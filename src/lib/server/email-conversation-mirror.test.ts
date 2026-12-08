// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ mirror: vi.fn(), queue: vi.fn(), flush: vi.fn(), load: vi.fn(), filters: [] as unknown[][] }));
vi.mock("./mail-actions", () => ({ mirrorAccountMessageAction: m.mirror, mirrorBulkAccountReadState: vi.fn(), queueMailboxActions: m.queue, flushQueuedMailboxActions: m.flush }));
vi.mock("./mail-accounts", async (original) => ({ ...(await original<typeof import("./mail-accounts")>()), loadMailAccount: m.load }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));

import { mirrorConversationCommand } from "./email-commands";

function db() {
  return {
    from: (table: string) => {
      let columns = "";
      const query = {
        select: (value: string) => { columns = value; return query; },
        eq: (...args: unknown[]) => { m.filters.push([table, "eq", ...args]); return query; },
        in: () => query, not: (...args: unknown[]) => { m.filters.push([table, "not", ...args]); return query; },
        limit: () => query,
        maybeSingle: async () => ({ data: { conversation_id: "c1" }, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({
          data: table === "email_conversation_members" && columns === "message_id"
            ? [{ message_id: "head" }, { message_id: "older" }, { message_id: "oldest" }]
            : table === "email_messages" ? [{ id: "older", account_id: "a1" }, { id: "oldest", account_id: "a1" }] : [],
          error: null,
        }).then(resolve),
      };
      return query;
    },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks(); m.filters = [];
  process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL = "true";
  m.mirror.mockResolvedValue({ localOnly: false });
  m.queue.mockResolvedValue(undefined);
  m.flush.mockResolvedValue({ sent: 2, failed: 0 });
  m.load.mockResolvedValue({ id: "a1", enabled: true, sync_actions: true, transport: "imap_smtp" });
});

it("archives the rest of the conversation in the mailbox, incoming mail only", async () => {
  await expect(mirrorConversationCommand("owner", { id: "head" }, "archive", db())).resolves.toEqual({ mirrored: 2, failed: 0 });
  expect(m.queue).toHaveBeenCalledWith("owner", [
    { accountId: "a1", messageId: "older", action: "archive" },
    { accountId: "a1", messageId: "oldest", action: "archive" },
  ], expect.anything());
  // One lease and one mailbox connection for the whole conversation.
  expect(m.flush.mock.calls).toEqual([["owner", "a1"]]);
  expect(m.filters).toContainEqual(["email_messages", "eq", "direction", "incoming"]);
});

it("counts a message the mailbox refused without stopping the others", async () => {
  m.flush.mockResolvedValue({ sent: 1, failed: 1 });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(mirrorConversationCommand("owner", { id: "head" }, "mark_trash", db())).resolves.toEqual({ mirrored: 1, failed: 1 });
  expect(m.queue.mock.calls[0][1]).toContainEqual({ accountId: "a1", messageId: "oldest", action: "trash" });
});

it("leaves accounts with one-way sync alone", async () => {
  m.load.mockResolvedValue({ id: "a1", enabled: true, sync_actions: false, transport: "imap_smtp" });
  await expect(mirrorConversationCommand("owner", { id: "head" }, "archive", db())).resolves.toEqual({ mirrored: 0, failed: 0 });
  expect(m.queue).not.toHaveBeenCalled();
});

it("leaves commands that do not move mail alone", async () => {
  await expect(mirrorConversationCommand("owner", { id: "head" }, "mark_fyi", db())).resolves.toEqual({ mirrored: 0, failed: 0 });
  expect(m.queue).not.toHaveBeenCalled();
});
