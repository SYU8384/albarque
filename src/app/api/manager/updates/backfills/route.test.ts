import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const m=vi.hoisted(()=>({rpc:vi.fn(),access:vi.fn(),available:vi.fn(),owner:"fixture-owner"}));
vi.mock("@/lib/server/route-envelope",()=>({
 withRouteAuth:(run:(user:{id:string},req:NextRequest)=>unknown)=>(req:NextRequest)=>run({id:m.owner},req),
}));
vi.mock("@/lib/server/connected-updates-discovery",()=>({connectedUpdatesBackfillsAvailable:m.available}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({rpc:m.rpc})}));
vi.mock("@/lib/server/ai-capabilities",()=>({requireAiAccess:m.access,AiAccessError:class extends Error{}}));
import { DELETE, GET, POST } from "./route";

const url="http://localhost/api/manager/updates/backfills";
const id="a0000000-0000-4000-8000-000000000001";
const accountId="b0000000-0000-4000-8000-000000000001";
const from="2026-11-04T00:00:00+09:00",through="2026-11-15T00:00:00+09:00";
const create=(body:unknown)=>new NextRequest(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{vi.resetAllMocks();m.available.mockReturnValue(true);});

it("admits a bounded backfill under the authenticated owner and existing AI entitlement",async()=>{
 m.rpc.mockResolvedValue({data:"accepted"});
 const result=await POST(create({requestId:id,accountId,from,through,userId:"foreign"}));
 expect(result.status).toBe(202);
 expect(await result.json()).toEqual({id});
 expect(m.access).toHaveBeenCalledWith(m.owner,expect.anything());
 expect(m.rpc).toHaveBeenCalledWith("om_request_connected_backfill",{
  p_user:m.owner,p_id:id,p_account:accountId,p_start:from,p_end:through,
 });
});
it("rejects malformed and disabled admission and preserves the request quota decision",async()=>{
 expect((await POST(create({requestId:id,accountId,from,through:"today"}))).status).toBe(400);
 expect((await POST(new NextRequest(url,{method:"POST",body:"{}"}))).status).toBe(415);
 m.available.mockReturnValueOnce(false);
 expect((await POST(create({requestId:id,accountId,from,through}))).status).toBe(503);
 expect(m.rpc).not.toHaveBeenCalled();
 m.rpc.mockResolvedValue({data:"request_limit"});
 expect((await POST(create({requestId:id,accountId,from,through}))).status).toBe(429);
});
it("scopes status and cancellation, including when new admission is paused",async()=>{
 m.available.mockReturnValue(false);
 m.rpc.mockResolvedValueOnce({data:null}).mockResolvedValueOnce({data:{id,status:"cancelled"}});
 expect((await GET(new NextRequest(url+"?id="+id))).status).toBe(404);
 expect(await (await DELETE(new NextRequest(url+"?id="+id,{method:"DELETE"}))).json()).toEqual({id,status:"cancelled"});
 expect(m.rpc.mock.calls).toEqual([
  ["om_connected_backfill_status",{p_user:m.owner,p_id:id,p_cancel:false}],
  ["om_connected_backfill_status",{p_user:m.owner,p_id:id,p_cancel:true}],
 ]);
});
