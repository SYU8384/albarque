import { beforeEach,describe,expect,it,vi } from "vitest";
const mocks=vi.hoisted(()=>({auth:vi.fn(),activity:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:mocks.auth,authApiErrorResponse:(error:{status?:number})=>error.status?{status:error.status,body:{error:"unauthorized"}}:undefined}));
vi.mock("@/lib/server/mailing-lists",()=>({getMailingListActivity:mocks.activity}));
import {GET} from "./route";
const id="a".repeat(64),url="https://app.albarque.com/api/email/mailing-lists/"+id+"/messages";
const get=(query="")=>GET(new Request(url+query),{params:Promise.resolve({id})});
describe("mailing-list activity route",()=>{
 beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockResolvedValue({id:"owner"});mocks.activity.mockResolvedValue({messages:[]});});
 it("requires authentication before reading any mail",async()=>{mocks.auth.mockRejectedValue({status:401});expect((await get()).status).toBe(401);expect(mocks.activity).not.toHaveBeenCalled();});
 it("uses authenticated owner, internal list identity and validated paging in the service",async()=>{
  const response=await get("?offset=50&accountId=foreign&sender=attacker@example.com");
  expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toBe("no-store");
  expect(mocks.activity).toHaveBeenCalledWith("owner",id,50);
 });
 it("defaults the offset to zero",async()=>{await get();expect(mocks.activity).toHaveBeenCalledWith("owner",id,0);});
 it("does not coerce malformed offsets into valid positions",async()=>{await get("?offset=1e2");expect(mocks.activity).toHaveBeenCalledWith("owner",id,NaN);});
});
