import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => ({ accessToken: "token" }),
  mailAccessToken: async () => "token",
}));
const imap = vi.hoisted(() => ({ messages: [] as Array<{ uid: number; flags?: Set<string> }> }));
vi.mock("./mail-imap-connection", () => ({
  connectImap: async () => ({
    usable: true,
    mailbox: { uidValidity: BigInt(7), highestModseq: BigInt(1) },
    getMailboxLock: async () => ({ release() {} }),
    search: async () => imap.messages.map((message) => message.uid),
    async *fetch() {
      for (const message of imap.messages)
        yield { ...message, source: Buffer.from("From: a@example.com\r\n\r\nhello"), internalDate: new Date("2026-10-17") };
    },
    logout: async () => {},
    close() {},
  }),
}));
import { createMailAdapter } from "./mail-adapters";
import type { StoredMailAccount } from "./mail-accounts";
import { gmailLabelsRead } from "./mail-read-state";

const account = {
  id: "account",
  user_id: "owner",
  provider: "outlook",
  transport: "graph",
  email: "owner@example.com",
  status: "connected",
} as StoredMailAccount;
const mime = "From: a@example.com\r\n\r\nhello";

describe("gmailLabelsRead", () => {
  it("reads the UNREAD label and treats missing labels as unknown", () => {
    expect(gmailLabelsRead(["INBOX"])).toBe(true);
    expect(gmailLabelsRead(["INBOX", "UNREAD"])).toBe(false);
    expect(gmailLabelsRead([])).toBe(true);
    expect(gmailLabelsRead(undefined)).toBeUndefined();
  });
});

describe("provider read state in sync batches", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    imap.messages = [];
  });

  it("Graph reports isRead and leaves an omitted value unknown", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/messages/delta")
      ? Response.json({
          value: [
            { id: "read", receivedDateTime: "2026-10-17T00:00:00Z", isRead: true },
            { id: "unread", receivedDateTime: "2026-10-17T00:00:00Z", isRead: false },
            { id: "unknown", receivedDateTime: "2026-10-17T00:00:00Z" },
          ],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=done",
        })
      : new Response(mime)));
    const adapter = await createMailAdapter(account);
    const batch = await adapter.batch({ id: "inbox", name: "Inbox", role: "inbox" }, {}, "2026-10-01");
    expect(batch.items.map((item) => [item.id, item.read])).toEqual([
      ["read", true],
      ["unread", false],
      ["unknown", undefined],
    ]);
    const request = String(vi.mocked(fetch).mock.calls[0][0]);
    expect(request).toContain("isRead");
  });

  it("Gmail reports read from the UNREAD label, including label-only history changes", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/history?")
      ? Response.json({ history: [{ messages: [{ id: "read" }, { id: "unread" }] }], historyId: "finished" })
      : Response.json({
          raw: Buffer.from(mime).toString("base64url"),
          labelIds: url.includes("/messages/unread?") ? ["INBOX", "UNREAD"] : ["INBOX"],
          internalDate: String(Date.parse("2026-10-17")),
        })));
    const adapter = await createMailAdapter({ ...account, provider: "gmail", transport: "gmail_api" });
    const batch = await adapter.batch({ id: "all", name: "Mail", role: "all" }, { historyId: "before" }, "2026-10-01");
    expect(batch.items.map((item) => [item.id, item.read])).toEqual([
      ["read", true],
      ["unread", false],
    ]);
  });

  it("IMAP reports read from the \\Seen flag", async () => {
    imap.messages = [
      { uid: 1, flags: new Set(["\\Seen", "\\Flagged"]) },
      { uid: 2, flags: new Set<string>() },
    ];
    const adapter = await createMailAdapter({
      ...account,
      provider: "imap",
      transport: "imap_smtp",
    });
    const batch = await adapter.batch({ id: "INBOX", name: "Inbox", role: "inbox" }, {}, "2026-10-01");
    expect(batch.items.map((item) => item.read)).toEqual([true, false]);
    await adapter.close();
  });
});
