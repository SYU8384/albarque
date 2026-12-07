// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest,NextResponse} from "next/server";
const m=vi.hoisted(()=>({guard:vi.fn(),batch:vi.fn()}));
vi.mock("@/lib/server/route-envelope",()=>({requireCronSecret:m.guard}));
vi.mock("@/lib/server/agent-memory-maintenance",()=>({processAgentMemoryBatch:m.batch}));
import {POST} from "./route";
const request=(body:unknown)=>new NextRequest("https://app.test/api/cron/agent-memory",{method:"POST",body:JSON.stringify(body)});
beforeEach(()=>{m.guard.mockReset().mockReturnValue(null);m.batch.mockReset().mockResolvedValue({processed:0});});
it("rejects unauthorized maintenance before reading or processing work",async()=>{
 m.guard.mockReturnValue(NextResponse.json({error:"Unauthorized"},{status:401}));
 expect((await POST(request({}))).status).toBe(401);expect(m.batch).not.toHaveBeenCalled();
});
it("rejects malformed owners and unexpected fields before processing",async()=>{
 for(const body of [null,[],{userId:"bad"},{userId:"00000000--------------------------------"},{owner:"foreign"}])expect((await POST(request(body))).status).toBe(400);
 expect(m.batch).not.toHaveBeenCalled();
});
it("allows a bounded authenticated owner batch",async()=>{
 const owner="00000000-0000-4000-8000-000000000026";
 expect((await POST(request({userId:owner}))).status).toBe(200);expect(m.batch).toHaveBeenCalledWith(owner);
});
it("does not disclose private errors",async()=>{
 m.batch.mockRejectedValue(new Error("private credential"));
 const response=await POST(request({}));expect(response.status).toBe(503);expect(await response.text()).not.toContain("private credential");
});
