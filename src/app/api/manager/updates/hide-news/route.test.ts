// @vitest-environment node
import {expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const hide=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(fn:Function)=>(request:NextRequest)=>fn({id:"owner"},request)}));
vi.mock("@/lib/server/shared-update-actions",()=>({hideUpdateNews:hide}));
import {POST} from "./route";
it.each([true,false])("hides only owned news and reports optimistic conflicts: %s",async hidden=>{
 hide.mockResolvedValue(hidden);const id="11111111-1111-4111-8111-111111111111";
 const result=await POST(new NextRequest("https://test/api",{method:"POST",body:JSON.stringify({messageId:id})}));
 expect(result.status).toBe(hidden?200:409);expect(hide).toHaveBeenCalledWith("owner",id);
});
