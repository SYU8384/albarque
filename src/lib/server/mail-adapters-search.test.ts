import { afterEach, describe, expect, it, vi } from "vitest";

const imap = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => ({ accessToken: "token", imapHost: "imap.example.com", username: "u", password: "p" }),
  mailAccessToken: async () => "token",
}));
vi.mock("./mail-senders", () => ({ requireMailSender: async (_account: unknown, email: string) => email }));
vi.mock("./mail-imap-connection", () => ({ connectImap: async () => imap.client }));

import { createMailAdapter, mailSearchText } from "./mail-adapters";
import type { StoredMailAccount } from "./mail-accounts";

const account = (transport: StoredMailAccount["transport"], provider: StoredMailAccount["provider"]) => ({
  id: "account", user_id: "owner", provider, transport, email: "owner@example.com", status: "connected",
}) as StoredMailAccount;
const mime = (subject: string) => `From: a@example.com\r\nSubject: ${subject}\r\n\r\nhello`;

describe("mailSearchText", () => {
  it("keeps one line without quotes or backslashes, at most 200 characters", () => {
    expect(mailSearchText('  "invoice"\\ 2024\r\nfrom:bob  ')).toBe("invoice 2024 from:bob");
    expect(mailSearchText("x".repeat(500))).toHaveLength(200);
    expect(mailSearchText(" \" ")).toBe("");
  });
});

describe("Gmail whole-mailbox search", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("searches all mail except trash, spam and drafts and returns MIME with labels", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ messages: [{ id: "m1" }, { id: "m2" }, { id: "gone" }, { id: "draft" }] }))
      .mockResolvedValueOnce(Response.json({ id: "m1", threadId: "t1", labelIds: ["INBOX"], internalDate: String(Date.parse("2023-01-02")), raw: Buffer.from(mime("one")).toString("base64url") }))
      .mockResolvedValueOnce(Response.json({ id: "m2", threadId: "t2", labelIds: ["UNREAD"], internalDate: String(Date.parse("2024-05-01")), raw: Buffer.from(mime("two")).toString("base64url") }))
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(Response.json({ id: "draft", labelIds: ["DRAFT"], internalDate: "1", raw: "eA" }));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account("gmail_api", "gmail"));
    const items = await adapter.search!("renewal", 25);
    const listUrl = new URL(fetch.mock.calls[0][0]);
    expect(listUrl.searchParams.get("q")).toBe("renewal -in:trash -in:spam -in:drafts");
    expect(listUrl.searchParams.get("maxResults")).toBe("25");
    expect(items.map(item => item.id)).toEqual(["m2", "m1"]);
    expect(items[0]).toMatchObject({ folderId: "all", read: false, threadId: "t2", flags: ["UNREAD"] });
    expect(items[1]).toMatchObject({ read: true, flags: ["INBOX"] });
    expect(items[1].raw.toString()).toContain("Subject: one");
  });

  it("reports a rate limit as a provider 429", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "30" } })));
    const adapter = await createMailAdapter(account("gmail_api", "gmail"));
    await expect(adapter.search!("renewal", 25)).rejects.toMatchObject({ providerStatus: 429 });
  });

  it("does not call the provider for an empty query", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account("gmail_api", "gmail"));
    expect(await adapter.search!(' "" ', 25)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Graph whole-mailbox search", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses $search with a quoted phrase, skips drafts and keeps the folder and read state", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ value: [
        { id: "a", receivedDateTime: "2022-01-01T00:00:00Z", isRead: true, parentFolderId: "archive-folder" },
        { id: "d", receivedDateTime: "2022-02-01T00:00:00Z", isDraft: true, parentFolderId: "drafts-folder" },
        { id: "b", receivedDateTime: "2023-01-01T00:00:00Z", isRead: false, parentFolderId: "inbox-folder" },
      ] }))
      .mockResolvedValueOnce(new Response(mime("a")))
      .mockResolvedValueOnce(new Response(mime("b")));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account("graph", "outlook"));
    const items = await adapter.search!('budget "q3"', 25);
    const url: string = fetch.mock.calls[0][0];
    expect(url).toContain("/me/messages?$search=" + encodeURIComponent('"budget q3"'));
    expect(url).toContain("$top=25");
    expect(fetch.mock.calls[0][1].headers.Prefer).toContain("ImmutableId");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(items.map(item => [item.id, item.folderId, item.read])).toEqual([["b", "inbox-folder", false], ["a", "archive-folder", true]]);
  });

  it("caps $top at 25", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ value: [] }));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account("graph", "outlook"));
    await adapter.search!("x", 500);
    expect(fetch.mock.calls[0][0]).toContain("$top=25");
  });
});

describe("IMAP whole-mailbox search", () => {
  it("searches Inbox first, skips trash, junk and virtual folders, and stops at the limit", async () => {
    const searched: string[] = [];
    let mailbox = "";
    const uidsByFolder: Record<string, number[]> = { INBOX: [3, 9, 7], Archive: [1, 2], Sent: [5] };
    const client = {
      usable: true,
      list: async () => [
        { path: "Trash", name: "Trash", specialUse: "\\Trash", flags: new Set() },
        { path: "Archive", name: "Archive", specialUse: "\\Archive", flags: new Set() },
        { path: "INBOX", name: "Inbox", flags: new Set() },
        { path: "[Gmail]/All Mail", name: "All Mail", specialUse: "\\All", flags: new Set() },
        { path: "Junk", name: "Junk", specialUse: "\\Junk", flags: new Set() },
        { path: "Sent", name: "Sent", specialUse: "\\Sent", flags: new Set() },
      ],
      get mailbox() { return { uidValidity: BigInt(42) }; },
      getMailboxLock: async (path: string, options: { readOnly?: boolean }) => {
        expect(options.readOnly).toBe(true);
        mailbox = path;
        searched.push(path);
        return { release: () => undefined };
      },
      search: async (query: { text?: string }) => {
        expect(query).toEqual({ text: "renewal" });
        return uidsByFolder[mailbox] ?? [];
      },
      fetch: async function* (uids: number[]) {
        for (const uid of uids) yield {
          uid, source: Buffer.from(mime(mailbox + uid)), flags: new Set(uid === 9 ? ["\\Seen"] : []),
          internalDate: new Date(Date.UTC(2020, 0, uid)),
        };
      },
      logout: async () => undefined,
      close: () => undefined,
    };
    imap.client = client;
    const adapter = await createMailAdapter(account("imap_smtp", "imap"));
    const items = await adapter.search!("renewal", 4);
    expect(searched).toEqual(["INBOX", "Archive"]);
    expect(items).toHaveLength(4);
    const inboxId = Buffer.from("INBOX").toString("base64url");
    expect(items.find(item => item.id === `${inboxId}:42:9`)).toMatchObject({ folderId: "INBOX", read: true });
    expect(items.filter(item => item.folderId === "Archive").map(item => item.id.split(":")[2])).toEqual(["2"]);
  });
});
