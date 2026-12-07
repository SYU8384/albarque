// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const m=vi.hoisted(()=>({read:vi.fn(),hidden:vi.fn()}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(fn:Function)=>(request:NextRequest)=>fn({id:"owner"},request)}));
vi.mock("@/lib/server/shared-update-actions",()=>({readSharedUpdateActions:m.read,hiddenUpdateNews:m.hidden}));
import {GET} from "./route";
const id="11111111-1111-4111-8111-111111111111";
beforeEach(()=>{vi.clearAllMocks();m.read.mockResolvedValue([]);m.hidden.mockResolvedValue([]);});
it("returns private noncached read state under authenticated ownership",async()=>{
 const response=await GET(new NextRequest("https://test/api?"+new URLSearchParams({sources:JSON.stringify([id]),messages:JSON.stringify([id])})));
 expect(response.status).toBe(200);expect(response.headers.get("Cache-Control")).toBe("no-store");
 expect(m.read).toHaveBeenCalledWith("owner",[id]);expect(m.hidden).toHaveBeenCalledWith("owner",[id]);
});
it.each(["bad",JSON.stringify(["not-a-uuid"]),JSON.stringify(Array(201).fill(id))])("rejects malformed or unbounded identity input: %s",async sources=>{
 const response=await GET(new NextRequest("https://test/api?"+new URLSearchParams({sources})));
 expect(response.status).toBe(400);expect(m.read).not.toHaveBeenCalled();
});
