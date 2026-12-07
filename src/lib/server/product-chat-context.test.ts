// @vitest-environment node
import {expect,it,vi} from "vitest";
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>{throw new Error("inject db");}}));
import {productChatContext,resetProductChatContext} from "./product-chat-context";
function fixture(existing=true){
 const calls:Array<[string,string,unknown[]]>=[];
 const from=vi.fn((table:string)=>{
  const query:any={};
  for(const name of ["select","eq","gt","order","limit","update","insert"]){
   query[name]=vi.fn((...args:unknown[])=>{calls.push([table,name,args]);return query;});
  }
  query.maybeSingle=vi.fn().mockResolvedValue({data:existing?{id:"owned-session",last_rotated_at:"2026-10-25T12:00:00Z"}:null,error:null});
  query.then=(resolve:(v:unknown)=>unknown)=>Promise.resolve(resolve({count:40,error:null}));
  return query;
 });
 return {db:{from} as never,calls};
}
it("counts only the owner's recent context after its reset marker and caps the window",async()=>{
 const {db,calls}=fixture();
 expect(await productChatContext("owner",db)).toMatchObject({messageCount:24,doctorWarnings:[]});
 for(const table of ["agent_sessions","manager_conversation_messages"])expect(calls).toContainEqual([table,"eq",["user_id","owner"]]);
 expect(calls).toContainEqual(["manager_conversation_messages","gt",["created_at","2026-10-25T12:00:00Z"]]);
});
it("resets only owned session metadata and leaves message/memory source records intact",async()=>{
 const {db,calls}=fixture();
 expect(await resetProductChatContext("owner",db)).toMatchObject({operation:"rotate",messageCount:0});
 expect(calls).toContainEqual(["agent_sessions","eq",["user_id","owner"]]);
 expect(calls).toContainEqual(["agent_sessions","eq",["id","owned-session"]]);
 expect(calls.every(([table])=>table==="agent_sessions")).toBe(true);
});
it("creates product session metadata when the owner has no legacy runtime binding",async()=>{
 const {db,calls}=fixture(false);await resetProductChatContext("new-owner",db);
 const insert=calls.find(([,method])=>method==="insert");
 expect(insert?.[2][0]).toMatchObject({user_id:"new-owner",kind:"continuous_chat",status:"monitoring",message_count:0});
});
