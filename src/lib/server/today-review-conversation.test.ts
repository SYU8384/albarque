// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({packet:vi.fn(),updates:vi.fn(),threads:vi.fn(),actions:vi.fn()}));
vi.mock("./review-store",()=>({getReviewPacket:m.packet}));
vi.mock("./manager-updates",()=>({getUpdatesState:m.updates}));
vi.mock("./update-threads",()=>({loadUpdateThreads:m.threads}));
vi.mock("./shared-update-actions",()=>({readSharedUpdateActions:m.actions}));
vi.mock("./manager-conversations",()=>({messageFromRow:(r:any)=>({id:r.id,role:r.role,body:r.body,...r.metadata})}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
import {resolveTodayReviewConversation,todayReviewEvidence} from "./today-review-conversation";
const email="11111111-1111-4111-8111-111111111111",proposal="22222222-2222-4222-8222-222222222222",update="33333333-3333-4333-8333-333333333333";
let records:Record<string,any[]>,reads:Array<{table:string;filters:Record<string,unknown>}>;
function database(){
 return {from:(table:string)=>{
  let filters:Record<string,unknown>={},insert:any;
  const q:any={select:()=>q,contains:()=>q,order:()=>q,limit:()=>q,eq:(key:string,value:unknown)=>{filters[key]=value;return q;},is:(key:string,value:unknown)=>{filters[key]=value;return q;},
   upsert:(row:any)=>{insert=row;return q;},
   maybeSingle:async()=>{reads.push({table,filters});return {data:(table==="manager_conversation_messages"&&!filters.id?[]:records[table]??[]).find(row=>Object.entries(filters).every(([key,value])=>value===null?row[key]==null:row[key]===value))??null,error:null};},
   then:(resolve:any)=>{if(insert){const rows=records[table]??=[];if(!rows.some(row=>row.id===insert.id))rows.push(insert);}return Promise.resolve({data:null,error:null}).then(resolve);}
  };return q;
 }} as never;
}
beforeEach(()=>{vi.clearAllMocks();records={email_messages:[{id:email,user_id:"owner",subject:"Appointment",triage_summary:"Your appointment is confirmed.",triage_suggested_action:"Review the event."}]};reads=[];
 m.packet.mockResolvedValue({id:proposal,title:"Review appointment",summary:"Appointment confirmed.",reason:"Check before adding.",status:"pending",mutations:[],sources:[{id:email,subject:"Appointment",summary:"Confirmed",receivedAt:"2026-11-10"}]});
 m.updates.mockResolvedValue({conversationId:"updates"});m.threads.mockResolvedValue([]);m.actions.mockResolvedValue([]);
});
it("opens email and its corresponding proposal in the same existing Update conversation",async()=>{
 m.actions.mockResolvedValue([{id:"action",proposalId:proposal,title:"Add appointment",kind:"calendar",state:"review",sourceIds:[email]}]);
 m.threads.mockResolvedValue([{card:{id:update,role:"assistant",body:"The clinic changed the time.",updateThread:{sourceIds:[email]}}}]);
 const a=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 const b=await resolveTodayReviewConversation("owner",{kind:"proposal",id:proposal},"en",database());
 expect(a).toEqual(b);expect(a).toMatchObject({standalone:false,conversationId:"updates",proposalId:proposal,message:{id:update}});
 expect(records.manager_conversations).toBeUndefined();
});
it("retains a standalone introduction and owner-scoped conversation across repeated opens",async()=>{
 const first=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 records.email_messages[0].triage_summary="A later assessment.";
 const second=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 expect(second).toEqual(first);expect(second.message.body).toContain("Your appointment is confirmed.");
 expect(records.manager_conversations).toHaveLength(1);expect(records.manager_conversation_messages).toHaveLength(1);
 expect(reads.every(read=>read.filters.user_id==="owner")).toBe(true);
});
it("does not pick an unrelated situation just because it shares a source",async()=>{
 m.threads.mockResolvedValue([1,2].map(n=>({card:{id:String(n),role:"assistant",body:"Different situation",updateThread:{sourceIds:[email]}}})));
 const result=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 expect(result.standalone).toBe(true);
});
it("rejects missing or cross-owner email and update IDs without creating conversations",async()=>{
 await expect(resolveTodayReviewConversation("other",{kind:"email",id:email},"en",database())).rejects.toThrow("TODAY_REVIEW_NOT_FOUND");
 await expect(resolveTodayReviewConversation("owner",{kind:"update",id:update},"en",database())).rejects.toThrow("TODAY_REVIEW_NOT_FOUND");
 expect(records.manager_conversations).toBeUndefined();
});
it("validates targets before querying and reloads live proposal evidence for each turn",async()=>{
 await expect(resolveTodayReviewConversation("owner",{kind:"proposal",id:"bad"},"en",database())).rejects.toThrow("TODAY_REVIEW_INVALID");
 expect(reads).toHaveLength(0);
 await todayReviewEvidence("owner",{kind:"proposal",id:proposal,sourceIds:[email]},database());
 expect(m.packet).toHaveBeenCalledWith("owner",proposal,expect.anything());
});

it("appends a later Update once to the existing email conversation",async()=>{
 const first=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 records.manager_conversation_messages.push({id:update,user_id:"owner",role:"assistant",body:"The time changed.",metadata:{calendarGap:{sourceId:email}}});
 const second=await resolveTodayReviewConversation("owner",{kind:"update",id:update},"en",database());
 await resolveTodayReviewConversation("owner",{kind:"update",id:update},"en",database());
 expect(second.conversationId).toBe(first.conversationId);
 expect(records.manager_conversation_messages.filter(row=>row.body==="The time changed.")).toHaveLength(2);
 expect(records.manager_conversations).toHaveLength(1);
});
it("recovers an interrupted initial seed write without duplicating the conversation",async()=>{
 const first=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 records.manager_conversation_messages=[];
 const second=await resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database());
 expect(second.conversationId).toBe(first.conversationId);
 expect(records.manager_conversations).toHaveLength(1);
 expect(records.manager_conversation_messages).toHaveLength(1);
});

it("opens a selected Update without scanning the complete feed or monitoring health",async()=>{
 records.manager_conversation_messages=[{id:update,user_id:"owner",conversation_id:"updates",role:"assistant",body:"The time changed.",metadata:{calendarGap:{sourceId:email}}}];
 m.updates.mockImplementation(()=>new Promise(()=>{}));m.threads.mockImplementation(()=>new Promise(()=>{}));
 const result=await Promise.race([resolveTodayReviewConversation("owner",{kind:"update",id:update},"en",database()),new Promise(resolve=>setTimeout(()=>resolve("blocked on unrelated feed work"),75))]);
 expect(result).toMatchObject({conversationId:"updates",standalone:false,message:{id:update}});
 expect(m.updates).not.toHaveBeenCalled();expect(m.threads).not.toHaveBeenCalled();
});

it("opens the first review from an initialized feed without polling monitoring health",async()=>{
 records.manager_proactive_settings=[{user_id:"owner",conversation_id:"updates"}];
 m.updates.mockImplementation(()=>new Promise(()=>{}));
 const result=await Promise.race([resolveTodayReviewConversation("owner",{kind:"email",id:email},"en",database()),new Promise(resolve=>setTimeout(()=>resolve("blocked on health"),75))]);
 expect(result).toMatchObject({standalone:true});
 expect(m.updates).not.toHaveBeenCalled();
 expect(reads.filter(read=>read.table==="manager_proactive_settings").every(read=>read.filters.user_id==="owner")).toBe(true);
});

it("reopens the exact saved Manager message without rebuilding its conversation", async () => {
  const first = await resolveTodayReviewConversation("owner", { kind: "email", id: email }, "en", database());
  records.email_messages[0].triage_summary = "A later, different note.";
  reads.length = 0;
  await expect(resolveTodayReviewConversation("owner", { kind: "original", id: first.message.id }, "ja", database())).resolves.toEqual(first);
  expect(reads).toEqual([{ table: "manager_conversation_messages", filters: { user_id: "owner", id: first.message.id, role: "assistant" } }]);
  await expect(resolveTodayReviewConversation("other", { kind: "original", id: first.message.id }, "en", database())).rejects.toThrow("TODAY_REVIEW_NOT_FOUND");
});

it("looks up a saved email conversation while linked actions are loading", async () => {
  await resolveTodayReviewConversation("owner", { kind: "email", id: email }, "en", database());
  reads.length = 0;
  let finishActions!: (actions: []) => void;
  m.actions.mockImplementationOnce(() => new Promise(resolve => { finishActions = resolve; }));
  const reopening = resolveTodayReviewConversation("owner", { kind: "email", id: email }, "en", database());
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(reads.some(read => read.table === "manager_conversation_messages")).toBe(true);
  } finally {
    finishActions([]);
    await reopening;
  }
});

it("deduplicates identical proposal summary and reason when seeding or reading back a review message", async () => {
  const repeated = "The presentation date and arrival time are confirmed, and the thread specifies Lin's presentation slot.";
  m.packet.mockResolvedValueOnce({
    id: proposal, title: "Create calendar item: Joint seminar presentations",
    summary: repeated, reason: repeated, status: "pending", mutations: [], sources: [],
  });
  const created = await resolveTodayReviewConversation("owner", { kind: "proposal", id: proposal }, "en", database());
  expect(created.message.body).toBe(repeated);

  records.manager_conversation_messages[0].body = `${repeated}\n\n${repeated}`;
  const reopened = await resolveTodayReviewConversation("owner", { kind: "proposal", id: proposal }, "en", database());
  expect(reopened.message.body).toBe(repeated);
});
