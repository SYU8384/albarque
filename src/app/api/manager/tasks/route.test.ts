// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const m=vi.hoisted(()=>({list:vi.fn(),enqueue:vi.fn(),process:vi.fn(),canStart:vi.fn(),after:vi.fn()}));
vi.mock("next/server",async original=>({...await original<typeof import("next/server")>(),after:m.after}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(handler:any)=>(request:NextRequest)=>handler({id:"owner"},request)}));
vi.mock("@/lib/server/agent-background-tasks",()=>({listAgentTasks:m.list,enqueueAgentTask:m.enqueue,processAgentTaskBatch:m.process}));
vi.mock("@/lib/server/agent-task-routing",()=>({canStartAgentTask:m.canStart}));
import {GET,POST} from "./route";
beforeEach(()=>{vi.clearAllMocks();m.list.mockResolvedValue([]);m.canStart.mockReturnValue(true);});
it("exposes one product capability without executor configuration",async()=>{
 const response=await GET(new NextRequest("http://app.test/api/manager/tasks"));
 expect(await response.json()).toEqual({tasks:[],canStart:true});expect(m.canStart).toHaveBeenCalledWith("owner");
});
it("keeps executor failure names out of user errors",async()=>{
 m.enqueue.mockRejectedValue(new Error("OPENCODE_PROVIDER_SETUP_REQUIRED"));
 const response=await POST(new NextRequest("http://app.test/api/manager/tasks",{method:"POST",body:JSON.stringify({prompt:"Research"})}));
 expect(response.status).toBe(503);const body=await response.json();
 expect(body.code).toBe("TASK_UNAVAILABLE");expect(JSON.stringify(body)).not.toMatch(/opencode|native|runtime|configuration/i);
});
it("admits tasks without an engine parameter and starts the worker after admission",async()=>{
 m.enqueue.mockResolvedValue({id:"task",status:"queued"});
 const input={conversationId:"chat",clientTaskId:"stable",prompt:"Research"};
 const response=await POST(new NextRequest("http://app.test/api/manager/tasks",{method:"POST",body:JSON.stringify(input)}));
 expect(response.status).toBe(202);expect(m.enqueue).toHaveBeenCalledWith("owner",input,undefined,"en");expect(m.after).toHaveBeenCalledOnce();
});
