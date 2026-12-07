import {beforeEach,it,expect,vi} from "vitest";
import {NextRequest} from "next/server";
const m=vi.hoisted(()=>({auth:vi.fn(),enqueue:vi.fn(),list:vi.fn(),process:vi.fn(),after:vi.fn()}));
vi.mock("next/server",async original=>({...await original<typeof import("next/server")>(),after:m.after}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:m.auth,authApiErrorResponse:(error:Error)=>error.message==="unauthorized"?{status:401,body:{error:"Sign in required."}}:null}));
vi.mock("@/lib/server/manager-chat-runs",()=>({enqueueManagerChat:m.enqueue,listManagerChatRuns:m.list,processManagerChatRun:m.process}));
import {GET,POST} from "./route";
const request=(body:unknown)=>new NextRequest("https://example.invalid/api/manager/chat-runs",{method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json"}});
beforeEach(()=>{vi.clearAllMocks();m.auth.mockResolvedValue({id:"owner"});m.list.mockResolvedValue([]);m.enqueue.mockResolvedValue({id:"run",status:"queued"});});
it("rejects anonymous admission and status access before touching run storage",async()=>{
 m.auth.mockRejectedValue(new Error("unauthorized"));expect((await POST(request({}))).status).toBe(401);expect((await GET(new Request("https://example.invalid/api/manager/chat-runs"))).status).toBe(401);expect(m.enqueue).not.toHaveBeenCalled();expect(m.list).not.toHaveBeenCalled();
});
it("acknowledges queued work without waiting for inference",async()=>{
 const body={mode:"chat",clientTurnId:"stable",conversationId:"conversation",userMessage:"Find relevant RA email"};const response=await POST(request(body));
 expect(response.status).toBe(202);expect(await response.json()).toEqual({run:{id:"run",status:"queued"}});expect(m.enqueue).toHaveBeenCalledWith("owner",body);expect(m.process).not.toHaveBeenCalled();expect(m.after).toHaveBeenCalledTimes(1);
});
it("returns a recoverable conflict without starting duplicate work",async()=>{
 m.enqueue.mockRejectedValue(new Error("CHAT_ALREADY_ACTIVE"));expect((await POST(request({}))).status).toBe(409);expect(m.after).not.toHaveBeenCalled();
});
it("does not expose private admission diagnostics",async()=>{
 m.enqueue.mockRejectedValue(new Error("private connection diagnostic"));const response=await POST(request({}));expect(response.status).toBe(503);expect(JSON.stringify(await response.json())).not.toContain("private connection diagnostic");
});
