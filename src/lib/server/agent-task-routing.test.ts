// @vitest-environment node
import {expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({readiness:vi.fn()}));
vi.mock("./ai-capabilities",()=>({modelReadiness:mocks.readiness}));
import {canStartAgentTask,selectAgentTaskBackend} from "./agent-task-routing";
const owner="22222222-2222-4222-8222-222222222222";
const tenant={baseUrl:"https://executor.test",authorization:"Bearer fixture",directory:"/isolated/owner",agent:"manager",providerIds:{account:"provider"}};
it("runs native unless a tenant executor is configured",()=>expect(selectAgentTaskBackend(owner,{})).toBe("native"));
it("uses the operator-configured per-user background executor",()=>expect(selectAgentTaskBackend(owner,{ALBARQUE_OPENCODE_TENANTS:JSON.stringify({[owner]:tenant})})).toBe("opencode"));
it("does not use another tenant's executor",()=>expect(selectAgentTaskBackend(owner,{ALBARQUE_OPENCODE_TENANTS:JSON.stringify({other:tenant})})).toBe("native"));
it("fails closed for a broken configured executor instead of switching backends",()=>expect(()=>selectAgentTaskBackend(owner,{ALBARQUE_OPENCODE_TENANTS:JSON.stringify({[owner]:{...tenant,authorization:""}})})).toThrow());
it("fails closed for an unreadable tenant list",()=>expect(()=>selectAgentTaskBackend(owner,{ALBARQUE_OPENCODE_TENANTS:"not-json"})).toThrow());

it("admits Luna tasks to native Responses before considering tenant executors",()=>{expect(selectAgentTaskBackend(owner,{ALBARQUE_RUNTIME_URL:"https://broker.test",ALBARQUE_RUNTIME_TOKEN:"token",ALBARQUE_OPENCODE_TENANTS:"invalid"},{provider:"openai",modelKey:"gpt-6-luna"})).toBe("native");expect(()=>selectAgentTaskBackend(owner,{},{provider:"openai",modelKey:"gpt-6-luna"})).toThrow("TASK_EXECUTION_UNAVAILABLE");});
it("runs Luna on the user's own key in the desktop app, which has no broker",()=>expect(selectAgentTaskBackend(owner,{ALBARQUE_DESKTOP:"1"},{provider:"openai",modelKey:"gpt-6-luna"})).toBe("native"));
it.each([["ready",true],["not_connected",false],["key_rejected",false],["cooling_down",false]] as const)("offers native background tasks only when AI readiness is %s",async(reason,canStart)=>{
  mocks.readiness.mockResolvedValue(reason);
  expect(await canStartAgentTask(owner)).toBe(canStart);
  expect(mocks.readiness).toHaveBeenCalledWith("chat");
});
