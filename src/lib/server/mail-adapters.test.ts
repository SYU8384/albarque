import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => ({ accessToken: "token" }),
  mailAccessToken: async () => "token",
}));
import { createMailAdapter } from "./mail-adapters";
import type { StoredMailAccount } from "./mail-accounts";
const account = {
  id: "account",
  user_id: "owner",
  provider: "outlook",
  transport: "graph",
  email: "owner@example.com",
  status: "connected",
} as StoredMailAccount;
describe("provider adapter checkpoints", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("Graph asks only for the import window and fetches MIME only inside it", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          value: [
            { id: "old", receivedDateTime: "2020-01-01" },
            { id: "new", receivedDateTime: "2026-10-17", isRead: true },
          ],
          "@odata.deltaLink":
            "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=saved",
        }),
      )
      .mockResolvedValueOnce(new Response("From: a@example.com\r\n\r\nhello"));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account),
      batch = await adapter.batch(
        { id: "inbox", name: "Inbox", role: "inbox" },
        {},
        "2026-10-01",
      );
    expect(decodeURIComponent(fetch.mock.calls[0][0])).toContain("$filter=receivedDateTime ge 2026-10-01T00:00:00.000Z");
    expect(fetch.mock.calls[0][1].headers.Prefer).toContain("ImmutableId");
    expect(batch.items).toHaveLength(1);
    expect(batch.items[0].id).toBe("new");
    expect(batch.cursor.url).toContain("token=saved");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("rejects a cursor pointing outside Graph", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter(account);
    await expect(
      adapter.batch(
        { id: "inbox", name: "Inbox", role: "inbox" },
        { url: "https://attacker.example/token" },
        "2026-10-01",
      ),
    ).rejects.toThrow("checkpoint");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not advance a checkpoint after a rate-limit response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 429 })),
    );
    const adapter = await createMailAdapter(account);
    await expect(
      adapter.batch(
        { id: "inbox", name: "Inbox", role: "inbox" },
        {},
        "2026-10-01",
      ),
    ).rejects.toThrow("request failed");
  });
  it("keeps Graph removals as tombstones", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          value: [{ id: "gone", "@removed": { reason: "deleted" } }],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/saved",
        }),
      ),
    );
    const adapter = await createMailAdapter(account);
    expect(
      (
        await adapter.batch(
          { id: "inbox", name: "Inbox", role: "inbox" },
          {},
          "2026-10-01",
        )
      ).items,
    ).toEqual([{ id: "gone", flags: [], removed: true }]);
  });
});

describe("Gmail batch read state", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["read", "unread"] as const)("updates the UNREAD label in one request for %s", async (action) => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter({ ...account, provider: "gmail", transport: "gmail_api" });

    await adapter.batchReadState!(["gmail-1", "gmail-2"], action);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify",
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
      ids: ["gmail-1", "gmail-2"],
      addLabelIds: action === "unread" ? ["UNREAD"] : [],
      removeLabelIds: action === "read" ? ["UNREAD"] : [],
    });
  });
});

describe("Gmail bounded history continuation", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("checkpoints only after every message in a history response is processed", async () => {
    let historyRequests = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("/history?")) {
        historyRequests++;
        return Response.json({
          history: [
            {
              id: "entry-1",
              messages: Array.from({ length: 45 }, (_, i) => ({ id: "m" + i })),
            },
          ],
          historyId: "next-history",
        });
      }
      return Response.json({
        raw: Buffer.from("From: example@example.com\r\n\r\nbody").toString(
          "base64url",
        ),
        labelIds: ["INBOX"],
        internalDate: String(Date.parse("2026-10-17")),
      });
    });
    vi.stubGlobal("fetch", fetch);
    const adapter = await createMailAdapter({
        ...account,
        provider: "gmail",
        transport: "gmail_api",
      }),
      folder = { id: "all", name: "Mail", role: "all" };
    const first = await adapter.batch(
      folder,
      { historyId: "before" },
      "2026-10-01",
    );
    expect(first.items).toHaveLength(20);
    expect(first.cursor.historyId).toBeUndefined();
    const second = await adapter.batch(folder, first.cursor, "2026-10-01");
    expect(second.items).toHaveLength(20);
    const last = await adapter.batch(folder, second.cursor, "2026-10-01");
    expect(last.items).toHaveLength(5);
    expect(last.cursor).toEqual({ historyId: "next-history" });
    expect(historyRequests).toBe(1);
    expect(
      new Set(
        [...first.items, ...second.items, ...last.items].map((item) => item.id),
      ).size,
    ).toBe(45);
  });
  it("retains unprocessed Gmail IDs when the batch byte limit is reached", async () => {
    const raw = Buffer.alloc(9 * 1024 * 1024, 65).toString("base64url");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/history?")
          ? Response.json({
              history: [{ messages: [{ id: "a" }, { id: "b" }, { id: "c" }] }],
              historyId: "complete",
            })
          : Response.json({
              raw,
              labelIds: ["INBOX"],
              internalDate: String(Date.parse("2026-10-17")),
            }),
      ),
    );
    const adapter = await createMailAdapter({
        ...account,
        provider: "gmail",
        transport: "gmail_api",
      }),
      folder = { id: "all", name: "Mail", role: "all" };
    const first = await adapter.batch(
      folder,
      { historyId: "before" },
      "2026-10-01",
    );
    expect(first.items).toHaveLength(2);
    expect(first.cursor.pendingIds).toEqual(["c"]);
    const last = await adapter.batch(folder, first.cursor, "2026-10-01");
    expect(last.items.map((item) => item.id)).toEqual(["c"]);
    expect(last.cursor).toEqual({ historyId: "complete" });
  });
});

it.each(["SPAM","TRASH"])("marks Gmail %s history records as removed and still advances the checkpoint",async label=>{
 const fetch=vi.fn(async(url:string)=>url.includes("/history?")?Response.json({history:[{messages:[{id:"excluded"},{id:"sent"}]}],historyId:"finished"}):Response.json(url.includes("/messages/excluded?")?{raw:Buffer.from("From: owner@example.com\r\n\r\nExcluded body").toString("base64url"),labelIds:[label],internalDate:String(Date.parse("2026-10-17"))}:{raw:Buffer.from("From: owner@example.com\r\n\r\nSent reply").toString("base64url"),labelIds:["SENT"],internalDate:String(Date.parse("2026-10-17"))}));
 vi.stubGlobal("fetch",fetch);
 try{
  const adapter=await createMailAdapter({...account,provider:"gmail",transport:"gmail_api"});
  const batch=await adapter.batch({id:"all",name:"Mail",role:"all"},{historyId:"before"},"2026-10-01");
  expect(batch.items.map(m=>[m.id,m.removed===true,Boolean(m.raw)])).toEqual([["excluded",true,false],["sent",false,true]]);
  expect(batch.cursor).toEqual({historyId:"finished"});
 }finally{vi.unstubAllGlobals();}
});
it("asks Gmail only for labels of mail already stored",async()=>{
 const fetch=vi.fn(async(url:string)=>url.includes("/history?")?Response.json({history:[{messages:[{id:"stored"}]}],historyId:"finished"}):Response.json({labelIds:["INBOX"],threadId:"t1",internalDate:String(Date.parse("2026-10-17"))}));
 vi.stubGlobal("fetch",fetch);
 try{
  const adapter=await createMailAdapter({...account,provider:"gmail",transport:"gmail_api"});
  const batch=await adapter.batch({id:"all",name:"Mail",role:"all"},{historyId:"before"},"2026-10-01",async()=>new Set(["stored"]));
  expect(fetch.mock.calls.some(([url])=>String(url).includes("/messages/stored?format=minimal"))).toBe(true);
  expect(batch.items).toEqual([{id:"stored",flags:["INBOX"],read:true,threadId:"t1"}]);
 }finally{vi.unstubAllGlobals();}
});
it.each(["DRAFT"])("skips Gmail %s history records and still advances the checkpoint",async label=>{
 const fetch=vi.fn(async(url:string)=>url.includes("/history?")?Response.json({history:[{messages:[{id:"excluded"},{id:"sent"}]}],historyId:"finished"}):Response.json(url.includes("/messages/excluded?")?{raw:Buffer.from("From: owner@example.com\r\n\r\nExcluded body").toString("base64url"),labelIds:[label],internalDate:String(Date.parse("2026-10-17"))}:{raw:Buffer.from("From: owner@example.com\r\n\r\nSent reply").toString("base64url"),labelIds:["SENT"],internalDate:String(Date.parse("2026-10-17"))}));
 vi.stubGlobal("fetch",fetch);
 try{
  const adapter=await createMailAdapter({...account,provider:"gmail",transport:"gmail_api"});
  const batch=await adapter.batch({id:"all",name:"Mail",role:"all"},{historyId:"before"},"2026-10-01");
  expect(batch.items.map(m=>m.id)).toEqual(["sent"]);
  expect(batch.items[0].flags).toEqual(["SENT"]);
  expect(batch.cursor).toEqual({historyId:"finished"});
 }finally{vi.unstubAllGlobals();}
});
it("Graph creates a high-importance MIME draft before sending",async()=>{
 const fetchMock=vi.fn().mockResolvedValueOnce(Response.json({id:"prepared"})).mockResolvedValueOnce(new Response(null,{status:202}));
 vi.stubGlobal("fetch",fetchMock);
 try {
  const adapter=await createMailAdapter(account);const prepared=vi.fn();
  await adapter.send({to:["recipient@example.com"],cc:[],bcc:[],subject:"Review",text:"Hello",highPriority:true,references:[],attachments:[]},prepared);
  const raw=Buffer.from(fetchMock.mock.calls[0][1].body,"base64").toString("utf8");
  expect(raw).toMatch(/Importance: High/i);expect(raw).toContain("X-Priority: 1");expect(prepared).toHaveBeenCalledWith("prepared");
 } finally {vi.unstubAllGlobals();}
});

it("skips an oversized Gmail message and still imports the mail after it", async () => {
  const huge = "A".repeat(35_000_000);
  const small = Buffer.from("From: sender@example.com\r\n\r\nBody").toString("base64url");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/history?")
    ? Response.json({ history: [{ messages: [{ id: "huge" }, { id: "next" }] }], historyId: "finished" })
    : Response.json({ raw: url.includes("/messages/huge?") ? huge : small, labelIds: ["INBOX"], internalDate: String(Date.parse("2026-10-17")) })));
  try {
    const adapter = await createMailAdapter({ ...account, provider: "gmail", transport: "gmail_api" });
    const batch = await adapter.batch({ id: "all", name: "Mail", role: "all" }, { historyId: "before" }, "2026-10-01");
    expect(batch.items.map(item => item.id)).toEqual(["next"]);
    expect(batch.oversized).toBe(1);
    expect(batch.cursor).toEqual({ historyId: "finished" });
  } finally { vi.unstubAllGlobals(); }
});
it("skips an oversized Graph message and still imports the mail after it", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/messages/delta")
    ? Response.json({ value: [{ id: "huge", receivedDateTime: "2026-10-17T00:00:00Z" }, { id: "next", receivedDateTime: "2026-10-17T00:00:00Z" }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=done" })
    : url.includes("/messages/huge/")
      ? new Response("x", { headers: { "content-length": String(26 * 1024 * 1024) } })
      : new Response("From: sender@example.com\r\n\r\nBody")));
  try {
    const adapter = await createMailAdapter(account);
    const batch = await adapter.batch({ id: "inbox", name: "Inbox", role: "inbox" }, {}, "2026-10-01");
    expect(batch.items.map(item => item.id)).toEqual(["next"]);
    expect(batch.oversized).toBe(1);
    expect(batch.cursor).not.toHaveProperty("pendingMessages");
  } finally { vi.unstubAllGlobals(); }
});
