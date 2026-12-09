// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  moveToFolder: vi.fn(), deleteFolder: vi.fn(), close: vi.fn(), triage: vi.fn(), release: vi.fn(),
  folder: { id: "f-projects", account_id: "acct", provider_id: "Projects", name: "Projects", role: "custom" } as Record<string, string> | null,
  mappings: [] as unknown[],
  directions: [] as Array<{ id: string }>,
  updates: [] as unknown[][],
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
vi.mock("./email-triage-settlement", () => ({ writeEmailTriage: m.triage }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  loadMailAccount: vi.fn(async () => ({ id: "acct", provider: "imap" })),
  requireMailAccounts: vi.fn(),
  claimMailAccount: vi.fn(async () => ({ account: { id: "acct" }, leaseId: "lease" })),
  releaseMailAccount: m.release,
}));
vi.mock("./mail-adapters", () => ({ createMailAdapter: vi.fn(async () => ({ moveToFolder: m.moveToFolder, deleteFolder: m.deleteFolder, close: m.close })) }));

import { deleteMailFolder, moveMessagesToFolder } from "./mail-folders";

function db() {
  return {
    from: (table: string) => {
      let columns = "";
      const query = {
        select: (value: string) => { columns = value; return query; },
        update: (value: unknown) => { m.updates.push([table, value]); return query; },
        eq: (...args: unknown[]) => { if (m.updates.length && table === "email_provider_messages") m.updates.at(-1)!.push(args); return query; },
        in: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => ({ data: m.folder, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({
          data: table === "email_provider_messages" ? m.mappings
            : table === "email_conversation_members" && columns === "conversation_id" ? [{ conversation_id: "c1" }]
            : table === "email_conversation_members" ? [{ message_id: "m1" }, { message_id: "m2" }, { message_id: "sent" }]
            : table === "email_messages" ? m.directions : [],
          error: null,
        }).then(resolve),
      };
      return query;
    },
  } as never;
}

const inboxCopy = (message: string, removed = false) => ({
  message_id: message, provider_id: `uid-${message}`, removed,
  email_account_folders: { provider_id: "INBOX", name: "Inbox", role: "inbox" },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.folder = { id: "f-projects", account_id: "acct", provider_id: "Projects", name: "Projects", role: "custom" };
  m.mappings = [inboxCopy("m1"), inboxCopy("m2")];
  m.directions = [{ id: "m2" }];
  m.updates = [];
  m.moveToFolder.mockResolvedValue(undefined);
});

it("moves the whole conversation in the mailbox, then files it here", async () => {
  await expect(moveMessagesToFolder("owner", ["m1"], "f-projects", db())).resolves.toEqual({ moved: 2, skipped: 0, folder: { id: "f-projects", name: "Projects" } });
  expect(m.moveToFolder.mock.calls).toEqual([
    [{ id: "INBOX", name: "Inbox", role: "inbox" }, "uid-m1", { id: "Projects", name: "Projects", role: "custom" }],
    [{ id: "INBOX", name: "Inbox", role: "inbox" }, "uid-m2", { id: "Projects", name: "Projects", role: "custom" }],
  ]);
  expect(m.triage).toHaveBeenCalledWith("owner", "m1", { disposition: "archived", reason: "Moved to Projects." }, "user", expect.anything());
  expect(m.release).toHaveBeenCalledWith({ id: "acct" }, "lease");
});

it("changes nothing here when the mailbox refuses the move", async () => {
  m.moveToFolder.mockRejectedValueOnce(new Error("NO [TRYCREATE]"));
  await expect(moveMessagesToFolder("owner", ["m1"], "f-projects", db())).rejects.toThrow("TRYCREATE");
  expect(m.triage).not.toHaveBeenCalled();
  expect(m.release).toHaveBeenCalled();
});

it("refuses folders that are not the user's own folders or labels", async () => {
  m.folder = { id: "f-trash", account_id: "acct", provider_id: "Trash", name: "Trash", role: "trash" };
  await expect(moveMessagesToFolder("owner", ["m1"], "f-trash", db())).rejects.toMatchObject({ status: 404 });
  m.folder = null;
  await expect(moveMessagesToFolder("owner", ["m1"], "missing", db())).rejects.toMatchObject({ status: 404 });
  expect(m.moveToFolder).not.toHaveBeenCalled();
});

it("asks for a sync when the messages have no copy in that mailbox yet", async () => {
  m.mappings = [inboxCopy("m1", true)];
  await expect(moveMessagesToFolder("owner", ["m1"], "f-projects", db())).rejects.toMatchObject({ status: 409 });
});

it("records where the message landed, so the folder lists it before the next sync", async () => {
  m.moveToFolder.mockResolvedValueOnce("UHJvamVjdHM:7:41").mockResolvedValueOnce(undefined);
  await moveMessagesToFolder("owner", ["m1"], "f-projects", db());
  expect(m.updates).toEqual([["email_provider_messages", { provider_id: "UHJvamVjdHM:7:41", folder_id: "f-projects" },
    ["user_id", "owner"], ["account_id", "acct"], ["provider_id", "uid-m1"]]]);
});

it("adds the Gmail label to the stored copy and takes it out of the inbox", async () => {
  m.folder = { id: "f-label", account_id: "acct", provider_id: "Label_9", name: "Receipts", role: "label" };
  m.mappings = [{ ...inboxCopy("m1"), flags: ["INBOX", "UNREAD"] }];
  m.directions = [];
  m.moveToFolder.mockImplementation(async (_source: unknown, id: string) => id);
  await moveMessagesToFolder("owner", ["m1"], "f-label", db());
  expect(m.updates[0].slice(0, 2)).toEqual(["email_provider_messages", { flags: ["UNREAD", "Label_9"] }]);
});

it("deletes a folder in the mailbox first, then keeps it here as removed", async () => {
  m.deleteFolder.mockResolvedValue(undefined);
  await expect(deleteMailFolder("owner", "f-projects", db())).resolves.toEqual({ deleted: { id: "f-projects", name: "Projects" }, removed: 1 });
  expect(m.deleteFolder).toHaveBeenCalledWith({ id: "Projects", name: "Projects", role: "custom" });
  expect(m.updates.map(([table, value]) => [table, value])).toEqual([
    ["email_account_folders", { role: "removed" }],
    ["email_provider_messages", { removed: true }],
  ]);
  expect(m.release).toHaveBeenCalledWith({ id: "acct" }, "lease");
});

it("changes nothing here when the mailbox refuses the delete", async () => {
  m.deleteFolder.mockRejectedValueOnce(new Error("NO folder not empty"));
  await expect(deleteMailFolder("owner", "f-projects", db())).rejects.toThrow("not empty");
  expect(m.updates).toEqual([]);
  expect(m.release).toHaveBeenCalled();
});

it("refuses to delete the mailbox's own folders, such as Archive", async () => {
  m.folder = { id: "f-archive", account_id: "acct", provider_id: "Archive", name: "Archive", role: "archive" };
  await expect(deleteMailFolder("owner", "f-archive", db())).rejects.toMatchObject({ status: 404 });
  expect(m.deleteFolder).not.toHaveBeenCalled();
});
