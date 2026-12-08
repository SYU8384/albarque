import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const credentials = vi.hoisted(() => ({ current: { accessToken: "token" } as Record<string, unknown> }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => credentials.current,
  mailAccessToken: async () => "token",
}));
import { createMailAdapter, MailSendNotSent } from "./mail-adapters";
import { MailAccountError, MailAccountReadOnlyError, type StoredMailAccount } from "./mail-accounts";

const graph = {
  id: "account", user_id: "owner", provider: "outlook", transport: "graph",
  email: "owner@example.com", status: "connected",
} as StoredMailAccount;
const gmail = { ...graph, provider: "gmail", transport: "gmail_api" } as StoredMailAccount;
const message = { to: ["a@example.com"], cc: [], bcc: [], subject: "Hi", text: "Hello", references: [], attachments: [] };
const inbox = { id: "inbox", name: "Inbox", role: "inbox" };

beforeEach(() => { credentials.current = { accessToken: "token" }; });
afterEach(() => vi.unstubAllGlobals());

function requests(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method ?? "GET", body: init?.body }));
}

describe("Graph send with large attachments", () => {
  it("keeps small files in the draft and uploads a large one in chunks before sending", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 1);
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/me/messages")) return Response.json({ id: "draft-1" }, { status: 201 });
      if (href.endsWith("/createUploadSession")) return Response.json({ uploadUrl: "https://outlook.office.com/api/v2.0/upload/abc" });
      if (href.startsWith("https://outlook.office.com")) {
        expect(new Headers(init?.headers).get("authorization")).toBeNull();
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 202 });
    });
    vi.stubGlobal("fetch", fetch);
    const result = await (await createMailAdapter(graph)).send({
      ...message,
      attachments: [
        { filename: "small.txt", content: Buffer.from("hi"), contentType: "text/plain" },
        { filename: "big.bin", content: big, contentType: "application/octet-stream" },
      ],
    }, async () => {});
    expect(result).toEqual({ id: "draft-1", accepted: true });
    const calls = requests(fetch).map(({ url, method }) => [method, url]);
    expect(calls[0]).toEqual(["POST", "https://graph.microsoft.com/v1.0/me/messages"]);
    expect(calls[1]).toEqual(["POST", "https://graph.microsoft.com/v1.0/me/messages/draft-1/attachments/createUploadSession"]);
    // 5 MiB in 3.125 MiB chunks: two PUTs.
    expect(calls.filter(([method]) => method === "PUT")).toHaveLength(2);
    expect(calls.at(-1)).toEqual(["POST", "https://graph.microsoft.com/v1.0/me/messages/draft-1/send"]);
    const mime = Buffer.from(String(requests(fetch)[0].body), "base64").toString("utf8");
    expect(mime).toContain("small.txt");
    expect(mime).not.toContain("big.bin");
  });

  it("removes the draft and reports not sent when an upload fails", async () => {
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/me/messages")) return Response.json({ id: "draft-1" }, { status: 201 });
      if (href.endsWith("/createUploadSession")) return Response.json({ uploadUrl: "https://outlook.office.com/api/v2.0/upload/abc" });
      if (href.startsWith("https://outlook.office.com")) return new Response(null, { status: 500 });
      return new Response(null, { status: init?.method === "DELETE" ? 204 : 202 });
    });
    vi.stubGlobal("fetch", fetch);
    const error = await (await createMailAdapter(graph)).send({ ...message, attachments: [{ filename: "big.bin", content: Buffer.alloc(4 * 1024 * 1024) }] }, async () => {}).catch(e => e);
    expect(error).toBeInstanceOf(MailSendNotSent);
    expect(requests(fetch).some(({ url, method }) => method === "DELETE" && url.endsWith("/me/messages/draft-1"))).toBe(true);
    expect(requests(fetch).some(({ url }) => url.endsWith("/send"))).toBe(false);
  });
});

describe("Graph send results", () => {
  it("treats 202 Accepted as a send and records the draft identity first", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "draft-1" }, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    const prepared = vi.fn(async () => {});
    const result = await (await createMailAdapter(graph)).send(message, prepared);
    expect(result).toEqual({ id: "draft-1", accepted: true });
    expect(prepared).toHaveBeenCalledWith("draft-1");
    expect(requests(fetch).map(({ url, method }) => [method, url])).toEqual([
      ["POST", "https://graph.microsoft.com/v1.0/me/messages"],
      ["POST", "https://graph.microsoft.com/v1.0/me/messages/draft-1/send"],
    ]);
  });

  it("reports a 4xx refusal as not sent and removes the stray draft", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "draft-1" }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "ErrorInvalidRecipients" } }, { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const error = await (await createMailAdapter(graph)).send(message, async () => {}).catch(e => e);
    expect(error).toBeInstanceOf(MailSendNotSent);
    expect(error.providerStatus).toBe(400);
    expect(requests(fetch)[2]).toMatchObject({ method: "DELETE", url: "https://graph.microsoft.com/v1.0/me/messages/draft-1" });
  });

  it.each([
    ["a 5xx", () => Promise.resolve(new Response("busy", { status: 503 }))],
    ["a timeout", () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))],
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
  ])("leaves %s on the send request ambiguous and keeps the draft", async (_name, failure) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "draft-1" }, { status: 201 }))
      .mockImplementationOnce(failure);
    vi.stubGlobal("fetch", fetch);
    const error = await (await createMailAdapter(graph)).send(message, async () => {}).catch(e => e);
    expect(error).not.toBeInstanceOf(MailSendNotSent);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("never asks Microsoft to send when the draft cannot be created", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("busy", { status: 500 }));
    vi.stubGlobal("fetch", fetch);
    const prepared = vi.fn(async () => {});
    await expect((await createMailAdapter(graph)).send(message, prepared)).rejects.toBeInstanceOf(MailSendNotSent);
    expect(prepared).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never sends when the draft identity cannot be recorded", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "draft-1" }, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await expect((await createMailAdapter(graph)).send(message, async () => { throw new Error("db down"); }))
      .rejects.toBeInstanceOf(MailSendNotSent);
    expect(requests(fetch).map(({ method }) => method)).toEqual(["POST", "DELETE"]);
  });

  it.each([
    [{ accessToken: "token", readOnly: true }],
    [{ accessToken: "token", scopes: "openid email offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read" }],
  ])("refuses to send from a read-only connection without contacting Microsoft", async (stored) => {
    credentials.current = stored;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(graph);
    expect(adapter.capabilities.send).toBe(false);
    await expect(adapter.send(message)).rejects.toBeInstanceOf(MailAccountReadOnlyError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps sending for a full grant", async () => {
    credentials.current = { accessToken: "token", scopes: "https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send" };
    vi.stubGlobal("fetch", vi.fn());
    expect((await createMailAdapter(graph)).capabilities.send).toBe(true);
  });
});

describe("Graph mailbox actions", () => {
  it.each([
    ["flag", "PATCH", "", { flag: { flagStatus: "flagged" } }],
    ["unflag", "PATCH", "", { flag: { flagStatus: "notFlagged" } }],
    ["read", "PATCH", "", { isRead: true }],
    ["spam", "POST", "/move", { destinationId: "junkemail" }],
    ["not_spam", "POST", "/move", { destinationId: "inbox" }],
    ["restore", "POST", "/move", { destinationId: "inbox" }],
    ["archive", "POST", "/move", { destinationId: "archive" }],
    ["trash", "POST", "/move", { destinationId: "deleteditems" }],
  ] as const)("%s sends the documented Graph request", async (action, method, suffix, body) => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await (await createMailAdapter(graph)).action(inbox, "AAMk/1=", action);
    const [request] = requests(fetch);
    expect(request.method).toBe(method);
    expect(request.url).toBe(`https://graph.microsoft.com/v1.0/me/messages/AAMk%2F1%3D${suffix}`);
    expect(JSON.parse(String(request.body))).toEqual(body);
  });

  it("updates read state through JSON batches of at most 20", async () => {
    const fetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const { requests: inner } = JSON.parse(String(init.body));
      return Response.json({ responses: inner.map((request: { id: string }) => ({ id: request.id, status: 200 })) });
    });
    vi.stubGlobal("fetch", fetch);
    const ids = Array.from({ length: 25 }, (_, index) => `m${index}`);
    await (await createMailAdapter(graph)).batchReadState!(ids, "unread");
    expect(fetch).toHaveBeenCalledTimes(2);
    const bodies = fetch.mock.calls.map(([url, init]) => { expect(url).toBe("https://graph.microsoft.com/v1.0/$batch"); return JSON.parse(String(init.body)); });
    expect(bodies.map(body => body.requests.length)).toEqual([20, 5]);
    expect(bodies[0].requests[0]).toEqual({
      id: "1", method: "PATCH", url: "/me/messages/m0",
      headers: { "content-type": "application/json", Prefer: 'IdType="ImmutableId"' },
      body: { isRead: false },
    });
  });

  it("fails the batch when any request in it fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ responses: [{ id: "1", status: 200 }, { id: "2", status: 429, headers: { "Retry-After": "30" } }] })));
    const error = await (await createMailAdapter(graph)).batchReadState!(["a", "b"], "read").catch(e => e);
    expect(error).toBeInstanceOf(MailAccountError);
    expect(error.status).toBe(503);
    expect(error.providerStatus).toBe(429);
  });

  it.each([
    ["flag", ["STARRED"], []],
    ["unflag", [], ["STARRED"]],
    ["spam", ["SPAM"], ["INBOX"]],
    ["not_spam", ["INBOX"], ["SPAM"]],
    ["restore", ["INBOX"], ["TRASH", "SPAM"]],
  ] as const)("carries %s to Gmail as label changes", async (action, addLabelIds, removeLabelIds) => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await (await createMailAdapter(gmail)).action({ id: "all", name: "Mail", role: "all" }, "g1", action);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/g1/modify");
    expect(JSON.parse(String(init.body))).toEqual({ addLabelIds, removeLabelIds });
  });
});

describe("Moving mail to the mailbox's own folders", () => {
  it("Outlook moves to the folder and returns the new id it gives the message", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "AAMk-moved" }));
    vi.stubGlobal("fetch", fetch);
    const landed = await (await createMailAdapter(graph)).moveToFolder!(inbox, "AAMk/1=", { id: "folder-42", name: "Projects", role: "custom" });
    expect(landed).toBe("AAMk-moved");
    const [request] = requests(fetch);
    expect(request.url).toBe("https://graph.microsoft.com/v1.0/me/messages/AAMk%2F1%3D/move");
    expect(JSON.parse(String(request.body))).toEqual({ destinationId: "folder-42" });
  });

  it("Gmail adds the label and takes the message out of the inbox, keeping its id", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const landed = await (await createMailAdapter(gmail)).moveToFolder!({ id: "all", name: "Mail", role: "all" }, "g-1", { id: "Label_9", name: "Receipts", path: "Receipts", role: "label" });
    expect(landed).toBe("g-1");
    const [request] = requests(fetch);
    expect(request.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/g-1/modify");
    expect(JSON.parse(String(request.body))).toEqual({ addLabelIds: ["Label_9"], removeLabelIds: ["INBOX"] });
  });

  it("Gmail lists the user's own labels next to All mail, and no system labels", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ labels: [
      { id: "INBOX", name: "INBOX", type: "system" },
      { id: "Label_9", name: "Receipts", type: "user" },
      { id: "Label_10", name: "Clients/Acme", type: "user" },
    ] })));
    await expect((await createMailAdapter(gmail)).folders()).resolves.toEqual([
      { id: "all", name: "Mail", role: "all" },
      { id: "Label_9", name: "Receipts", path: "Receipts", role: "label" },
      { id: "Label_10", name: "Acme", path: "Clients/Acme", role: "label" },
    ]);
  });
});

describe("Delete forever", () => {
  it("deletes Outlook mail for good, and treats mail already gone as done", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(graph);
    await adapter.action(inbox, "m1", "delete");
    await adapter.action(inbox, "m2", "delete");
    expect(requests(fetch).map(r => [r.method, r.url])).toEqual([
      ["POST", "https://graph.microsoft.com/v1.0/me/messages/m1/permanentDelete"],
      ["POST", "https://graph.microsoft.com/v1.0/me/messages/m2/permanentDelete"],
    ]);
  });

  it("moves Gmail mail to Trash, since deleting for good needs wider Gmail access", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await (await createMailAdapter(gmail)).action(inbox, "g1", "delete");
    expect(requests(fetch)[0]).toMatchObject({ method: "POST", url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/g1/modify" });
    expect(JSON.parse(String(requests(fetch)[0]!.body))).toEqual({ addLabelIds: ["TRASH"], removeLabelIds: ["INBOX", "SPAM"] });
  });
});
