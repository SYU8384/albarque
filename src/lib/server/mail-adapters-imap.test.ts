// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const imap = vi.hoisted(() => ({ client: undefined as unknown, sendMail: vi.fn() }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => ({ imapHost: "imap.example.com", smtpHost: "smtp.example.com", smtpPort: 587, username: "u", password: "p" }),
}));
vi.mock("./mail-senders", () => ({ requireMailSender: async (_account: unknown, email: string) => email }));
vi.mock("./mail-imap-connection", () => ({ connectImap: async () => imap.client }));
vi.mock("./mail-network", () => ({ resolveMailEndpoint: async (host: string, port: number) => ({ host, port, servername: host }) }));

import { createMailAdapter, decodeUidRanges, encodeUidRanges, fromHeader } from "./mail-adapters";
import type { StoredMailAccount } from "./mail-accounts";

const account = { id: "account", user_id: "owner", provider: "imap", transport: "imap_smtp", email: "owner@example.com", status: "connected" } as StoredMailAccount;
const INBOX = { id: "INBOX", name: "INBOX", role: "inbox" };
const folderId = (uid: number, validity = "7") => Buffer.from("INBOX").toString("base64url") + `:${validity}:${uid}`;

type Message = { uid: number; flags: Set<string> };

/** A fake ImapFlow over one mailbox. */
function fakeClient({ uids, modseq = BigInt(10), capabilities = ["MOVE"], folders = [{ path: "INBOX", name: "INBOX" }] }: {
  uids: number[]; modseq?: bigint; capabilities?: string[];
  folders?: Array<{ path: string; name: string; specialUse?: string }>;
}) {
  const messages: Message[] = uids.map(uid => ({ uid, flags: new Set(uid % 2 ? ["\\Seen"] : []) }));
  const client = {
    usable: true,
    mailbox: { uidValidity: BigInt(7), highestModseq: modseq },
    capabilities: new Map(capabilities.map(name => [name, true])),
    fetches: [] as Array<{ range: number[]; query: Record<string, unknown>; options: Record<string, unknown> }>,
    list: vi.fn(async () => folders.map(f => ({ ...f, flags: new Set<string>() }))),
    getMailboxLock: vi.fn(async () => ({ release: () => {} })),
    search: vi.fn(async (_query?: unknown, _options?: unknown) => messages.map(m => m.uid)),
    fetch: vi.fn(function (range: number[], query: Record<string, unknown>, options: Record<string, unknown>) {
      client.fetches.push({ range, query, options });
      const selected = messages.filter(m => range.includes(m.uid));
      return (async function* () {
        for (const m of selected) yield { uid: m.uid, flags: m.flags, internalDate: new Date("2026-12-01"), ...(query.source ? { source: Buffer.from(`Subject: ${m.uid}\r\n\r\nbody`) } : {}) };
      })();
    }),
    messageMove: vi.fn(), messageCopy: vi.fn(), messageDelete: vi.fn(), messageFlagsAdd: vi.fn(), messageFlagsRemove: vi.fn(),
    mailboxCreate: vi.fn(async (path: string) => { folders.push({ path, name: path }); }),
    append: vi.fn(),
    logout: vi.fn(), close: vi.fn(),
  };
  return client;
}

beforeEach(() => { vi.clearAllMocks(); });

describe("IMAP sync batches", () => {
  it("imports new UIDs 20 at a time and then only asks for what is new", async () => {
    const client = fakeClient({ uids: Array.from({ length: 25 }, (_, i) => i + 1) });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    const first = await adapter.batch(INBOX, {}, "2026-11-01");
    expect(first.items.filter(i => i.raw).map(i => i.id)).toEqual(Array.from({ length: 20 }, (_, i) => folderId(i + 1)));
    expect(first.more).toBe(true);
    const second = await adapter.batch(INBOX, first.cursor, "2026-11-01");
    expect(second.items.filter(i => i.raw).map(i => i.id)).toEqual([21, 22, 23, 24, 25].map(uid => folderId(uid)));
    expect(second.more).toBe(false);
    expect(second.cursor).toMatchObject({ after: 25, caughtUp: true });
    // Caught up: no message source is fetched again, and an unchanged mailbox is not asked for flags.
    client.fetches.length = 0;
    const third = await adapter.batch(INBOX, second.cursor, "2026-11-01");
    expect(third.items).toEqual([]);
    expect(client.fetches).toEqual([]);
  });

  it("reads flag changes on known mail without downloading it, using CONDSTORE", async () => {
    const client = fakeClient({ uids: [1, 2, 3], modseq: BigInt(12) });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    const batch = await adapter.batch(INBOX, { uidValidity: "7", after: 3, knownUids: [1, 2, 3], highestModseq: "10" }, "2026-11-01");
    expect(client.fetches).toHaveLength(1);
    expect(client.fetches[0]).toMatchObject({ range: [1, 2, 3], query: { flags: true, uid: true }, options: { uid: true, changedSince: BigInt(10) } });
    expect(batch.items.every(item => !item.raw)).toBe(true);
    expect(batch.items.map(item => [item.id, item.read])).toEqual([[folderId(1), true], [folderId(2), false], [folderId(3), true]]);
  });

  it("continues an older cursor that went back to the start once it had caught up", async () => {
    const client = fakeClient({ uids: [1, 2, 3, 4] });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    const batch = await adapter.batch(INBOX, { uidValidity: "7", after: 0, knownUids: [1, 2, 3], highestModseq: "10" }, "2026-11-01");
    expect(batch.items.filter(i => i.raw).map(i => i.id)).toEqual([folderId(4)]);
  });

  it("reports mail that left the folder as removed", async () => {
    const client = fakeClient({ uids: [1, 3] });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    const batch = await adapter.batch(INBOX, { uidValidity: "7", after: 3, knownUids: [1, 2, 3], highestModseq: "10" }, "2026-11-01");
    expect(batch.items.filter(i => i.removed).map(i => i.id)).toEqual([folderId(2)]);
  });
});

describe("IMAP sync cost", () => {
  it("stores known UIDs as ranges", () => {
    expect(encodeUidRanges([5, 1, 2, 3, 9, 10])).toBe("1:3,5,9:10");
    expect(decodeUidRanges("1:3,5,9:10")).toEqual([1, 2, 3, 5, 9, 10]);
    expect(decodeUidRanges("")).toEqual([]);
  });

  it("reads flags at most once a minute without CONDSTORE", async () => {
    const client = fakeClient({ uids: [1, 2, 3], modseq: undefined as never });
    (client.mailbox as { highestModseq?: bigint }).highestModseq = undefined;
    imap.client = client;
    const adapter = await createMailAdapter(account);
    const first = await adapter.batch(INBOX, { uidValidity: "7", after: 3, knownUids: [1, 2, 3] }, "2026-11-01");
    expect(client.fetches).toHaveLength(1);
    expect(first.cursor).toMatchObject({ knownRanges: "1:3" });
    client.fetches.length = 0;
    await adapter.batch(INBOX, first.cursor, "2026-11-01");
    expect(client.fetches).toEqual([]);
  });
});

describe("IMAP mailbox actions", () => {
  it("creates an Archive folder when the server has none", async () => {
    const client = fakeClient({ uids: [5] });
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "archive");
    expect(client.mailboxCreate).toHaveBeenCalledWith("Archive");
    expect(client.messageMove).toHaveBeenCalledWith("5", "Archive", { uid: true });
  });

  it("finds a Junk folder by name and copies then deletes without MOVE", async () => {
    const client = fakeClient({ uids: [5], capabilities: ["UIDPLUS"], folders: [{ path: "INBOX", name: "INBOX" }, { path: "INBOX.Junk", name: "Junk" }] });
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "spam");
    expect(client.messageCopy).toHaveBeenCalledWith("5", "INBOX.Junk", { uid: true });
    expect(client.messageDelete).toHaveBeenCalledWith("5", { uid: true });
  });

  it("stars with \\Flagged", async () => {
    const client = fakeClient({ uids: [5] });
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "flag");
    expect(client.messageFlagsAdd).toHaveBeenCalledWith("5", ["\\Flagged"], { uid: true });
  });

  it("returns where a trashed message landed, so Restore can find it", async () => {
    const client = fakeClient({ uids: [5], capabilities: ["MOVE", "UIDPLUS"], folders: [{ path: "INBOX", name: "INBOX" }, { path: "Trash", name: "Trash", specialUse: "\\Trash" }] });
    client.messageMove.mockResolvedValue({ uidValidity: BigInt(4), uidMap: new Map([[5, 90]]) });
    imap.client = client;
    const landed = await (await createMailAdapter(account)).action(INBOX, folderId(5), "trash");
    expect(landed).toEqual({ id: Buffer.from("Trash").toString("base64url") + ":4:90", folderId: "Trash" });
  });

  it("restores from Trash by Message-ID when the stored copy still names the Inbox", async () => {
    const client = fakeClient({ uids: [5], folders: [{ path: "INBOX", name: "INBOX" }, { path: "Trash", name: "Trash", specialUse: "\\Trash" }] });
    client.search.mockImplementation(async (query: unknown) => (query as { header?: unknown }).header ? [77] : [5]);
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "restore", { messageIdHeader: "<m@example.com>" });
    expect(client.search).toHaveBeenCalledWith({ header: { "message-id": "<m@example.com>" } }, { uid: true });
    expect(client.messageMove).toHaveBeenCalledWith("77", "INBOX", { uid: true });
  });

  it("says the message is gone when Trash and Junk don't have it", async () => {
    const client = fakeClient({ uids: [5], folders: [{ path: "INBOX", name: "INBOX" }, { path: "Junk", name: "Junk" }] });
    client.search.mockImplementation(async () => []);
    imap.client = client;
    await expect((await createMailAdapter(account)).action(INBOX, folderId(5), "not_spam", { messageIdHeader: "<m@example.com>", removed: true }))
      .rejects.toMatchObject({ status: 404 });
    expect(client.messageMove).not.toHaveBeenCalled();
  });

  it("deletes a message for good where the stored copy is, else finds it in Trash by Message-ID", async () => {
    const client = fakeClient({ uids: [5], folders: [{ path: "INBOX", name: "INBOX" }, { path: "Trash", name: "Trash", specialUse: "\\Trash" }] });
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "delete", { messageIdHeader: "<m@example.com>" });
    expect(client.messageDelete).toHaveBeenCalledExactlyOnceWith("5", { uid: true });
    client.messageDelete.mockClear();
    client.search.mockImplementation(async (query: unknown) => (query as { header?: unknown }).header ? [77, 78] : []);
    imap.client = client;
    await (await createMailAdapter(account)).action(INBOX, folderId(5), "delete", { messageIdHeader: "<m@example.com>" });
    expect(client.messageDelete).toHaveBeenCalledExactlyOnceWith("77,78", { uid: true });
  });

  it("explains when the server can't search non-English text", async () => {
    const client = fakeClient({ uids: [5] });
    client.search.mockRejectedValue(Object.assign(new Error("Command failed"), { responseText: "[BADCHARSET (US-ASCII)] Unsupported charset" }));
    imap.client = client;
    await expect((await createMailAdapter(account)).search!("会议纪要", 10)).rejects.toMatchObject({ status: 422 });
  });

  it("marks many messages read in one command per folder", async () => {
    const client = fakeClient({ uids: [5, 6] });
    imap.client = client;
    await (await createMailAdapter(account)).batchReadState!([folderId(5), folderId(6)], "read");
    expect(client.messageFlagsAdd).toHaveBeenCalledExactlyOnceWith("5,6", ["\\Seen"], { uid: true });
  });
});

describe("IMAP Move to folder", () => {
  it("moves the message and returns where it landed when the server says", async () => {
    const client = fakeClient({ uids: [5], capabilities: ["MOVE", "UIDPLUS"] });
    client.messageMove.mockResolvedValue({ path: "INBOX", destination: "Projects", uidValidity: BigInt(9), uidMap: new Map([[5, 41]]) });
    imap.client = client;
    const landed = await (await createMailAdapter(account)).moveToFolder!(INBOX, folderId(5), { id: "Projects", name: "Projects", role: "custom" });
    expect(client.messageMove).toHaveBeenCalledWith("5", "Projects", { uid: true });
    expect(landed).toBe(Buffer.from("Projects").toString("base64url") + ":9:41");
  });

  it("leaves the new id to the next sync when the server doesn't say", async () => {
    const client = fakeClient({ uids: [5] });
    client.messageMove.mockResolvedValue({ path: "INBOX", destination: "Projects" });
    imap.client = client;
    await expect((await createMailAdapter(account)).moveToFolder!(INBOX, folderId(5), { id: "Projects", name: "Projects", role: "custom" })).resolves.toBeUndefined();
  });

  it("refuses when the folder was reset since the last sync", async () => {
    imap.client = fakeClient({ uids: [5] });
    await expect((await createMailAdapter(account)).moveToFolder!(INBOX, folderId(5, "3"), { id: "Projects", name: "Projects", role: "custom" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("From header", () => {
  it("adds the name when there is one and keeps it to one line", () => {
    expect(fromHeader("a@example.com", " Alice\r\nExample ")).toEqual({ name: "Alice Example", address: "a@example.com" });
    expect(fromHeader("a@example.com", "")).toBe("a@example.com");
    expect(fromHeader("a@example.com")).toBe("a@example.com");
  });
});

describe("IMAP folder delete", () => {
  it("deletes an empty folder without subfolders", async () => {
    const client = Object.assign(fakeClient({ uids: [], folders: [{ path: "INBOX", name: "INBOX" }, { path: "Old", name: "Old" }] }), {
      status: vi.fn(async () => ({ path: "Old", messages: 0 })), mailboxDelete: vi.fn(),
    });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    await adapter.deleteFolder!({ id: "Old", name: "Old", role: "custom" });
    expect(client.mailboxDelete).toHaveBeenCalledWith("Old");
  });

  it("refuses a folder that still holds mail, since IMAP would delete the mail for good", async () => {
    const client = Object.assign(fakeClient({ uids: [] }), {
      status: vi.fn(async () => ({ path: "Old", messages: 4 })), mailboxDelete: vi.fn(),
    });
    imap.client = client;
    const adapter = await createMailAdapter(account);
    await expect(adapter.deleteFolder!({ id: "Old", name: "Old", role: "custom" })).rejects.toMatchObject({ status: 409 });
    expect(client.mailboxDelete).not.toHaveBeenCalled();
  });
});
