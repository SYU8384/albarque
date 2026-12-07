import {beforeEach,describe,it,expect,vi} from "vitest";
const mocks=vi.hoisted(()=>({auth:vi.fn(),get:vi.fn(),scan:vi.fn(),unsubscribe:vi.fn(),block:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:mocks.auth,authApiErrorResponse:(e:{status?:number})=>e.status?{status:e.status,body:{error:"unauthorized"}}:undefined}));
vi.mock("@/lib/server/mailing-lists",()=>({getMailingLists:mocks.get,startMailingListScan:mocks.scan,requestMailingListUnsubscribe:mocks.unsubscribe,setMailingListSenderBlocked:mocks.block}));
import {GET,POST} from "./route";
const url="https://app.albarque.com/api/email/mailing-lists",one="a".repeat(64),two="b".repeat(64);
const post=(body:unknown,origin?:string)=>POST(new Request(url,{method:"POST",headers:{"content-type":"application/json",...(origin?{origin}:{})},body:JSON.stringify(body)}));
describe("mailing-list route",()=>{
 beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockResolvedValue({id:"owner"});mocks.get.mockResolvedValue({lists:[]});mocks.unsubscribe.mockImplementation(async(_u,id)=>({id,status:"request_sent"}));});
 it("requires authentication",async()=>{mocks.auth.mockRejectedValue({status:401});expect((await GET(new Request(url))).status).toBe(401);expect(mocks.get).not.toHaveBeenCalled();});
 it("forwards account scope with authenticated ownership",async()=>{await GET(new Request(url+"?accountId=account"));expect(mocks.get).toHaveBeenCalledWith("owner","account");});
 it("keeps batch failures separate and takes destinations only from internal IDs",async()=>{mocks.unsubscribe.mockRejectedValueOnce(new Error());const response=await post({operation:"unsubscribe",ids:[one,two],url:"https://evil.example"});const body=await response.json();expect(body.results.map((r:{status:string})=>r.status)).toEqual(["failed","request_sent"]);expect(mocks.unsubscribe).toHaveBeenNthCalledWith(2,"owner",two);});
 it.each([{operation:"unsubscribe",ids:[one,one]},{operation:"unsubscribe",ids:["https://evil.example"]},{operation:"unsubscribe",ids:[]},{operation:"scan",accountId:null}])("rejects invalid input",async input=>expect((await post(input)).status).toBe(400));
 it("rejects cross-origin writes",async()=>{expect((await post({operation:"unsubscribe",ids:[one]},"https://evil.example")).status).toBe(403);expect(mocks.unsubscribe).not.toHaveBeenCalled();});
 it("queues only the specified owned account",async()=>{await post({operation:"scan",accountId:"account"});expect(mocks.scan).toHaveBeenCalledWith("owner","account");});
 it("takes sender identity from the owned list rather than client fields",async()=>{
  await post({operation:"block_sender",id:one,blocked:true,sender:"victim@example.com",ruleId:"foreign"});
  expect(mocks.block).toHaveBeenCalledWith("owner",one,true);
 });
 it("requires an explicit boolean for block changes",async()=>{
  expect((await post({operation:"block_sender",id:one,blocked:"false"})).status).toBe(400);
  expect(mocks.block).not.toHaveBeenCalled();
 });
 it("rejects cross-origin sender blocking",async()=>{
  expect((await post({operation:"block_sender",id:one,blocked:true},"https://evil.example")).status).toBe(403);
  expect(mocks.block).not.toHaveBeenCalled();
 });
});
