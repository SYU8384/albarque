// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import { drainQueuedMailboxActions } from "./mail-actions";

function fakeDb(rows: unknown[]) {
  const deleted: unknown[] = [];
  const db = {
    from(table: string) {
      const query: Record<string, unknown> = {};
      let deleting = false;
      Object.assign(query, {
        select: () => query, lte: () => query, order: () => query, limit: async () => ({ data: rows, error: null }),
        eq: (column: string, value: unknown) => { if (deleting && column === "id") deleted.push(value); return query; },
        delete: () => { deleting = true; return query; },
        maybeSingle: async () => ({ data: table === "email_account_folders" ? { provider_id: "Trash", name: "Trash", role: "trash" } : null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
      });
      return query;
    },
  };
  return { db: db as never, deleted };
}

it("sends a queued deletion with the mailbox's own ids, and drops changes for mail deleted here", async () => {
  const { db, deleted } = fakeDb([
    { id: "q1", message_id: null, action: "delete", folder_id: null, attempts: 0, provider_id: "uid-9", provider_folder: "Trash", message_header: "<m@x>" },
    { id: "q2", message_id: null, action: "read", folder_id: null, attempts: 0 },
  ]);
  const action = vi.fn();
  const result = await drainQueuedMailboxActions({ id: "acct", user_id: "u1", transport: "imap_smtp" }, { action } as never, db);
  expect(action).toHaveBeenCalledExactlyOnceWith({ id: "Trash", name: "Trash", role: "trash" }, "uid-9", "delete", { messageIdHeader: "<m@x>" });
  expect(result).toEqual({ sent: 1, failed: 0 });
  expect(deleted).toEqual(["q1", "q2"]);
});
