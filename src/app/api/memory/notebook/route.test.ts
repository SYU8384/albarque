vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted:true,runtimeAvailable:true,available:true,reason:"available" }),
}));
import {NextRequest} from "next/server";
import {beforeEach,describe,it,expect,vi} from "vitest";
const mocks=vi.hoisted(()=>({owner:"owner" as string|null,edit:vi.fn(),undo:vi.fn(),rpc:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({
 requireAuthenticatedUser:async()=>{if(!mocks.owner)throw new Error("AUTH");return{id:mocks.owner};},
 authApiErrorResponse:(error:unknown)=>error instanceof Error && error.message==="AUTH"?{status:401,body:{error:"Authentication required"}}:undefined
}));
vi.mock("@/lib/server/memory-notebook",()=>({editNotebook:mocks.edit,undoNotebookChange:mocks.undo,getNotebookState:async()=>({revision:2,groups:[],members:[]})}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({rpc:mocks.rpc})}));
import {PATCH,POST} from "./route";
import {POST as UNDO} from "./changes/[id]/undo/route";
const request=(body:unknown)=>new NextRequest("http://localhost/api/memory/notebook",{method:"PATCH",body:JSON.stringify(body)});
beforeEach(()=>{mocks.owner="owner";mocks.edit.mockReset().mockResolvedValue(undefined);mocks.undo.mockReset().mockResolvedValue(undefined);mocks.rpc.mockReset().mockResolvedValue({error:null});});
describe("notebook API ownership and freshness",()=>{
 it("uses authenticated ownership rather than payload ownership",async()=>{
  expect((await PATCH(request({userId:"foreign",expectedRevision:1,edit:{action:"rename",groupId:"study",title:"Research"}}))).status).toBe(200);
  expect(mocks.edit).toHaveBeenCalledWith("owner",1,{action:"rename",groupId:"study",title:"Research"});
 });
 it("refuses anonymous edits, retries, and undo",async()=>{
  mocks.owner=null;
  expect((await PATCH(request({}))).status).toBe(401);
  expect((await POST(request({}))).status).toBe(401);
  expect((await UNDO(request({}),{params:Promise.resolve({id:"7c100000-0000-4000-8000-000000000001"})})).status).toBe(401);
  expect(mocks.edit).not.toHaveBeenCalled();expect(mocks.rpc).not.toHaveBeenCalled();expect(mocks.undo).not.toHaveBeenCalled();
 });
 it("reports stale organization and stale undo as conflicts",async()=>{
  mocks.edit.mockRejectedValue(new Error("MEMORY_STALE_REVIEW"));
  expect((await PATCH(request({expectedRevision:1,edit:{action:"move"}}))).status).toBe(409);
  mocks.undo.mockRejectedValue(new Error("MEMORY_STALE_REVIEW"));
  expect((await UNDO(request({}),{params:Promise.resolve({id:"7c100000-0000-4000-8000-000000000001"})})).status).toBe(409);
 });
 it("does not expose a foreign receipt and only queues work on retry",async()=>{
  mocks.undo.mockRejectedValue(new Error("MEMORY_NOT_FOUND"));
  expect((await UNDO(request({}),{params:Promise.resolve({id:"7c100000-0000-4000-8000-000000000001"})})).status).toBe(404);
  expect((await POST(request({}))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("om_request_memory_reconciliation",{p_user_id:"owner"});
 });
});
