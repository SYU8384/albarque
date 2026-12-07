import {beforeEach,it,expect,vi} from "vitest";
import {NextRequest} from "next/server";
const mocks=vi.hoisted(()=>({auth:vi.fn(),row:vi.fn(),rpc:vi.fn(),eq:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:mocks.auth,authApiErrorResponse:()=>undefined}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>{const q={select:()=>q,eq:mocks.eq,maybeSingle:mocks.row};mocks.eq.mockReturnValue(q);return {from:()=>q,rpc:mocks.rpc};}}));
vi.mock("@/lib/server/email-sent-follow-up-context",()=>({hydrateSentFollowUpContext:vi.fn().mockResolvedValue(true)}));
import {POST} from "./route";
const id="11111111-1111-4111-8111-111111111111",account="22222222-2222-4222-8222-222222222222";
const body=()=>({expectedOwnerId:"owner",draftId:id,dueAt:new Date(Date.now()+86400000).toISOString(),note:"Signature"});
const request=(data:unknown)=>new NextRequest("http://localhost/api/email/follow-ups/sent",{method:"POST",body:JSON.stringify(data)});
beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockResolvedValue({id:"owner"});mocks.row.mockResolvedValue({data:{state:"sent",account_id:account,sent_message_id:`account:${account}:%3Csent%40example.com%3E`},error:null});mocks.rpc.mockResolvedValue({data:{sourceMessageId:id,existing:false},error:null});});
it("decodes only the server-owned confirmed receipt and scopes the draft to its owner",async()=>{
 expect((await POST(request({...body(),nativeId:"forged"}))).status).toBe(200);
 expect(mocks.eq).toHaveBeenCalledWith("user_id","owner");
 expect(mocks.rpc).toHaveBeenCalledWith("om_schedule_sent_email_follow_up",expect.objectContaining({p_user_id:"owner",p_native_id:"<sent@example.com>"}));
});
it("refuses uncertain sends and account changes without creating tracking",async()=>{
 mocks.row.mockResolvedValue({data:{state:"delivery_unknown"},error:null});
 expect((await POST(request(body()))).status).toBe(409);
 expect((await POST(request({...body(),expectedOwnerId:"other"}))).status).toBe(409);
 expect(mocks.rpc).not.toHaveBeenCalled();
});
