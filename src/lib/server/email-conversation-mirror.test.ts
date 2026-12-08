// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ mirror: vi.fn(), filters: [] as unknown[][] }));
vi.mock("./mail-actions", () => ({ mirrorAccountMessageAction: m.mirror, mirrorBulkAccountReadState: vi.fn() }));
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
            : table === "email_messages" ? [{ id: "older" }, { id: "oldest" }] : [],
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
});

it("archives the rest of the conversation in the mailbox, incoming mail only", async () => {
  await expect(mirrorConversationCommand("owner", { id: "head" }, "archive", db())).resolves.toEqual({ mirrored: 2, failed: 0 });
  expect(m.mirror.mock.calls).toEqual([["owner", "older", "archive"], ["owner", "oldest", "archive"]]);
  expect(m.filters).toContainEqual(["email_messages", "eq", "direction", "incoming"]);
});

it("counts a message the mailbox refused without stopping the others", async () => {
  m.mirror.mockRejectedValueOnce(new Error("gone"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(mirrorConversationCommand("owner", { id: "head" }, "mark_trash", db())).resolves.toEqual({ mirrored: 1, failed: 1 });
  expect(m.mirror).toHaveBeenLastCalledWith("owner", "oldest", "trash");
});

it("leaves commands that do not move mail alone", async () => {
  await expect(mirrorConversationCommand("owner", { id: "head" }, "mark_fyi", db())).resolves.toEqual({ mirrored: 0, failed: 0 });
  expect(m.mirror).not.toHaveBeenCalled();
});
