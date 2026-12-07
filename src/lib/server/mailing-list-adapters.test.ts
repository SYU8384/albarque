import {afterEach,describe,it,expect,vi} from "vitest";
vi.mock("./mail-accounts",async original=>({...await original<typeof import("./mail-accounts")>(),accountCredentials:()=>({accessToken:"fixture"}),mailAccessToken:async()=>"fixture"}));
import {createMailAdapter} from "./mail-adapters";
import type {StoredMailAccount} from "./mail-accounts";
const account={id:"account",user_id:"owner",provider:"gmail",transport:"gmail_api",email:"me@example.com",status:"connected"} as StoredMailAccount;
describe("historical mailing-list metadata",()=>{
 afterEach(()=>vi.unstubAllGlobals());
 it("Gmail scans older archived mail with metadata only and resumes without moving sync cursors",async()=>{
  const fetcher=vi.fn(async(url:string)=>{
   if(url.includes("/messages?"))return Response.json({messages:[{id:"one"},{id:"sent"}],nextPageToken:"next"});
   return Response.json({id:"one",internalDate:"1700000000000",labelIds:url.includes("sent?")?["SENT"]:[],payload:{headers:[{name:"From",value:"Newsletter <a@example.com>"},{name:"List-ID",value:"news.example.com"},{name:"Message-ID",value:"<one@example.com>"}]}});
  });vi.stubGlobal("fetch",fetcher);
  const adapter=await createMailAdapter(account);const cursor={before:1700000001,page:"saved"};
  const batch=await adapter.mailingListBatch!(cursor);
  const url=new URL(fetcher.mock.calls[0][0]);expect(url.searchParams.get("q")).toBe("-in:spam -in:trash -in:sent -in:drafts before:1700000001");expect(url.searchParams.get("pageToken")).toBe("saved");
  expect(batch.items).toHaveLength(1);expect(batch.items[0].metadata.listId).toBe("news.example.com");
  expect(batch.cursor).toEqual({before:1700000001,page:"next"});expect(batch.complete).toBe(false);expect(cursor.page).toBe("saved");
  expect(fetcher.mock.calls.slice(1).every(call=>call[0].endsWith("format=metadata"))).toBe(true);
 });
 it("Gmail marks completion and retries the same page after rate limits",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({messages:[]})));
  const adapter=await createMailAdapter(account);expect((await adapter.mailingListBatch!({})).complete).toBe(true);
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("",{status:429})));
  await expect(adapter.mailingListBatch!({page:"saved"})).rejects.toThrow("provider request");
 });
 it("Graph scans headers in incoming folders and rejects external checkpoints",async()=>{
  const fetcher=vi.fn(async(url:string)=>{
   if(url.includes("$select=id")&&!url.includes("internetMessage"))return Response.json({id:url.match(/mailFolders\/([^?]+)/)?.[1]});
   if(url.includes("mailFolders?"))return Response.json({value:[{id:"inbox",displayName:"Inbox"},{id:"sentitems",displayName:"Sent"}]});
   return Response.json({value:[{id:"one",from:{emailAddress:{address:"a@example.com"}},receivedDateTime:"2026-10-01",internetMessageHeaders:[{name:"List-Id",value:"news.example.com"}]}]});
  });vi.stubGlobal("fetch",fetcher);const adapter=await createMailAdapter({...account,provider:"outlook",transport:"graph"});
  const batch=await adapter.mailingListBatch!({});expect(batch.complete).toBe(true);expect(batch.items).toHaveLength(1);expect(fetcher.mock.calls.at(-1)![0]).toContain("internetMessageHeaders");expect(fetcher.mock.calls.some(c=>c[0].includes("$value"))).toBe(false);
  await expect(adapter.mailingListBatch!({folder:0,folderId:"inbox",url:"https://evil.example/token"})).rejects.toThrow("checkpoint");
 });
});
