import {describe,it,expect,vi,beforeEach} from "vitest";
import {NextRequest} from "next/server";
const mocks=vi.hoisted(()=>({get:vi.fn(),update:vi.fn(),rpc:vi.fn()}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(handler:Function)=>(request:NextRequest,context:unknown)=>handler({id:"owner"},request,context)}));
vi.mock("@/lib/server/review-store",()=>({getReviewPacket:mocks.get,updateReviewPacket:mocks.update,reviewApiErrorResponse:vi.fn()}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({rpc:mocks.rpc})}));
import {PATCH} from "./route";
const context={params:Promise.resolve({id:"packet"})};
const request=(body:object)=>new NextRequest("http://localhost/api/proposals/packet",{method:"PATCH",body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();mocks.get.mockResolvedValue({mutations:[{id:"c",kind:"create_contact"},{id:"t",kind:"create_task"}],selectedMutationIds:["c","t"]});mocks.update.mockResolvedValue({packet:{id:"packet"}});});
describe("scoped proposal API",()=>{
 it("preserves hidden selection state when choosing a visible contact",async()=>{await PATCH(request({action:"update_selection",destination:"relationships",expectedUpdatedAt:"v1",selectedMutationIds:["c"]}),context);expect(mocks.update.mock.calls[0][2].selectedMutationIds).toEqual(["c","t"]);});
 it("cannot approve an unseen task from Relationships",async()=>{const response=await PATCH(request({action:"approve_selected",destination:"relationships",expectedUpdatedAt:"v1",selectedMutationIds:["t"]}),context);expect(response.status).toBe(400);expect(mocks.update).not.toHaveBeenCalled();});
 it("forces mutation-only approval even if the caller omits the client flag",async()=>{await PATCH(request({action:"approve_selected",destination:"relationships",expectedUpdatedAt:"v1",selectedMutationIds:["c"]}),context);expect(mocks.update.mock.calls[0][4]).toEqual({mutationOnly:true,contextual:true});});
 it("requires a version for scoped decisions",async()=>{const response=await PATCH(request({action:"approve_selected",destination:"relationships",selectedMutationIds:["c"]}),context);expect(response.status).toBe(400);expect(mocks.update).not.toHaveBeenCalled();});
});
