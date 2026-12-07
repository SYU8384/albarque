import { beforeEach, describe, expect, it, vi } from "vitest";
const mock=vi.hoisted(()=>({from:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({from:mock.from})}));
import { resolveManagerReply, getManagerConversation } from "./manager-conversations";
const row={id:"c",title:"Email briefing",title_source:"manual",created_at:"now",updated_at:"now",pinned_at:null,archived_at:null};
const message=(id:string,reportId="r")=>({id,role:"assistant",body:"# Original report",metadata:{briefing:{routineRunId:"run",reportId}},created_at:"now"});
function query(result:unknown){const q:any={};for(const method of ["select","eq","is","in","order"])q[method]=vi.fn(()=>q);q.single=vi.fn(async()=>result);q.maybeSingle=vi.fn(async()=>({data:Array.isArray((result as any).data)?(result as any).data.find((row:any)=>row.id===q.eq.mock.calls.find(([key]:any[])=>key==="id")?.[1])??null:(result as any).data,error:null}));q.then=(resolve:any,reject:any)=>Promise.resolve(result).then(resolve,reject);return q;}
beforeEach(()=>mock.from.mockReset());
describe("briefing report history hydration",()=>{
 it("batch-loads distinct reports with the authenticated owner filter",async()=>{
 const conversations=query({data:row});const messages=query({data:[message("1"),message("2"),message("3","missing")]});const reports=query({data:[{id:"r",title:"Saved",window_label:"Last week",generated_at:"now",overview:"Overview",groups_json:[]}]});mock.from.mockImplementation((table)=>table==="manager_conversations"?conversations:table==="manager_conversation_messages"?messages:reports);
 const result=await getManagerConversation("owner","c");expect(reports.eq).toHaveBeenCalledWith("user_id","owner");expect(reports.in).toHaveBeenCalledWith("id",["r","missing"]);expect(mock.from.mock.calls.filter(([t])=>t==="email_summary_reports")).toHaveLength(1);expect(result?.messages[0].briefing?.report?.title).toBe("Saved");expect(result?.messages[2].briefing?.report).toBeUndefined();expect(result?.messages[0].body).toBe("# Original report");
 });
 it("preserves history when report reads fail",async()=>{
 mock.from.mockImplementation((table)=>query(table==="manager_conversations"?{data:row}:table==="manager_conversation_messages"?{data:[message("1")]}:{error:{message:"unavailable"}}));expect((await getManagerConversation("owner","c"))?.messages[0].body).toBe("# Original report");
 });
 it("does not fetch reports for ordinary chats or unauthorized conversations",async()=>{
 mock.from.mockImplementation((table)=>query(table==="manager_conversations"?{data:row}:{data:[{...message("1"),metadata:{}}]}));await getManagerConversation("owner","c");expect(mock.from).not.toHaveBeenCalledWith("email_summary_reports");mock.from.mockReset();mock.from.mockReturnValue(query({data:null}));expect(await getManagerConversation("other","c")).toBeNull();expect(mock.from).toHaveBeenCalledTimes(1);
 });
});

describe("selected Manager messages", () => {
 it.each(["user", "assistant"])("resolves an owned %s message without requiring an email", async role => {
   const conversations=query({data:row});const messages=query({data:[{...message("selected"),role,metadata:{}}]});
   mock.from.mockImplementation(table=>table==="manager_conversations"?conversations:messages);
   expect(await resolveManagerReply("owner","c","selected")).toEqual({replyTo:{messageId:"selected",preview:"# Original report"},selectedMessageContext:{messageId:"selected",role,body:"# Original report"},hasEmailSource:false});
   expect(conversations.eq).toHaveBeenCalledWith("user_id","owner");expect(conversations.is).toHaveBeenCalledWith("archived_at",null);
   expect(messages.eq).toHaveBeenCalledWith("user_id","owner");expect(messages.eq).toHaveBeenCalledWith("conversation_id","c");
 });
 it("rejects a target outside the selected conversation",async()=>{
   mock.from.mockImplementation(table=>query(table==="manager_conversations"?{data:row}:{data:[]}));
   await expect(resolveManagerReply("owner","c","foreign")).rejects.toThrow("MANAGER_REPLY_NOT_FOUND");
 });
 it("rejects inaccessible or archived conversations",async()=>{
   mock.from.mockReturnValue(query({data:null}));
   await expect(resolveManagerReply("other","c","selected")).rejects.toThrow("MANAGER_REPLY_NOT_FOUND");
   expect(mock.from).toHaveBeenCalledTimes(1);
 });
});

it("presents saved proactive conversations as Activity history without replacing their identity or history", async()=>{
 mock.from.mockImplementation(table=>query(table==="manager_conversations"?{data:{...row,kind:"proactive",title:"For you"}}:{data:[]}));
 const saved=await getManagerConversation("owner","c");
 expect(saved?.conversation).toMatchObject({id:"c",kind:"proactive",title:"Activity history"});
});

it("loads saved contextual links in both metadata formats without rewriting history",async()=>{
 const links=[{url:"https://vercel.com/docs/manage-spend",label:"Spending controls",placement:"nextStep",provenance:{kind:"source",sourceType:"email",sourceId:"mail",sourceVersion:"v1"},verifiedAt:"2026-10-31T00:00:00Z"}];
 const saved=[{...message("email"),metadata:{proactive:{sourceMessageId:"mail",highlight:{summary:"Usage notice",relatedLinks:links}}}},{...message("connected"),metadata:{updateFinding:{id:"f",summary:"Usage notice",relatedLinks:links,sources:[]}}}];
 mock.from.mockImplementation(table=>query(table==="manager_conversations"?{data:row}:table==="manager_conversation_messages"?{data:saved}:{data:[]}));
 const result=await getManagerConversation("owner","c");
 expect(result?.messages[0].proactive?.highlight?.relatedLinks).toEqual(links);expect(result?.messages[1].updateFinding?.relatedLinks).toEqual(links);expect(result?.messages[0].body).toBe("# Original report");
});

it("fills missing citation labels with an owned email subject and ignores unknown record IDs", async () => {
  const id = "dbe11e95-941b-4e79-9688-223575bdf2a6";
  const other = "116e268a-f15a-4daf-aa86-75314456dc14";
  const emails = query({ data: [{ id, subject: "Cloud billing alert", received_at: "2026-11-06" }] });
  mock.from.mockImplementation(table => table === "email_messages" ? emails : query(table === "manager_conversations"
    ? { data: row }
    : { data: [{ ...message("reply"), metadata: {}, body: `Check the billing account. [${id}] [${other}]` }] }));
  const result = await getManagerConversation("owner", "c");
  expect(emails.eq).toHaveBeenCalledWith("user_id", "owner");
  expect(emails.in).toHaveBeenCalledWith("id", [id, other]);
  expect(result?.messages[0].citations).toEqual([
    { id, sourceType: "email", label: "Cloud billing alert", excerpt: "", capturedAt: "2026-11-06" },
  ]);
});


it("exposes owned admission provenance for stable user-message reconciliation", async () => {
  mock.from.mockImplementation(table => query(table === "manager_conversations" ? { data: row } : { data: [{ ...message("sent"), role: "user", metadata: { chatRunId: "owned-run" } }] }));
  const result = await getManagerConversation("owner", "c");
  expect(result?.messages[0]).toMatchObject({ id: "sent", role: "user", chatRunId: "owned-run" });
});
