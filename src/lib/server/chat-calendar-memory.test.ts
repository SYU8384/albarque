// @vitest-environment node
import{expect,it,vi}from"vitest";
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>{throw new Error("inject db");}}));
import{conversationAgentContext}from"./agent-memory";
it("retains the exact saved calendar ID/date for follow-up edits without arbitrary metadata",async()=>{
 const rows=[{id:"reply",role:"assistant",body:"Saved. What time or location?",created_at:"2026-11-08",calendar_receipt:{items:[{id:"event",title:"Meet Seito",startsAt:"2026-11-09T12:00:00Z",allDay:true,location:""}]},private:"discard"}];
 const q:any={select:vi.fn(()=>q),eq:vi.fn(()=>q),is:vi.fn(()=>q),order:vi.fn(()=>q),limit:vi.fn(()=>q),maybeSingle:vi.fn().mockResolvedValue({data:{id:"chat"},error:null}),then:(resolve:any)=>Promise.resolve({data:rows,error:null}).then(resolve)};
 const result=await conversationAgentContext("owner","chat",{from:()=>q}as never);expect(result[0]).toMatchObject({savedCalendarItems:[{id:"event",startsAt:"2026-11-09T12:00:00Z"}]});expect(result[0]).not.toHaveProperty("private");expect(q.eq).toHaveBeenCalledWith("user_id","owner");
});