// @vitest-environment node
import {expect,it} from "vitest";
import {selectAgentTaskBackend} from "./agent-task-routing";
const owner="22222222-2222-4222-8222-222222222222";
const native={ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({account:{baseUrl:"https://provider.test/v1",apiKey:"fixture"}})};
const tenant={baseUrl:"https://executor.test",authorization:"Bearer fixture",directory:"/isolated/owner",agent:"manager",providerIds:{account:"provider"}};
it("chooses configured direct execution without requiring any browser preference",()=>expect(selectAgentTaskBackend(owner,native)).toBe("native"));
it("uses the operator-configured per-user background executor",()=>expect(selectAgentTaskBackend(owner,{...native,ALBARQUE_OPENCODE_TENANTS:JSON.stringify({[owner]:tenant})})).toBe("opencode"));
it("does not use another tenant's executor",()=>expect(selectAgentTaskBackend(owner,{...native,ALBARQUE_OPENCODE_TENANTS:JSON.stringify({other:tenant})})).toBe("native"));
it("fails closed for a broken configured executor instead of switching backends",()=>expect(()=>selectAgentTaskBackend(owner,{...native,ALBARQUE_OPENCODE_TENANTS:JSON.stringify({[owner]:{...tenant,authorization:""}})})).toThrow());
it.each([{}, {ALBARQUE_DIRECT_CONNECTIONS:"{}"},{ALBARQUE_DIRECT_CONNECTIONS:"not-json"},{...native,ALBARQUE_OPENCODE_TENANTS:"not-json"}])("does not advertise unconfigured or invalid execution",env=>expect(()=>selectAgentTaskBackend(owner,env)).toThrow());

it("admits Luna tasks to native Responses before considering tenant executors",()=>{expect(selectAgentTaskBackend(owner,{ALBARQUE_RUNTIME_URL:"https://broker.test",ALBARQUE_RUNTIME_TOKEN:"token",ALBARQUE_OPENCODE_TENANTS:"invalid"},{provider:"openai",modelKey:"gpt-6-luna"})).toBe("native");expect(()=>selectAgentTaskBackend(owner,native,{provider:"openai",modelKey:"gpt-6-luna"})).toThrow("TASK_EXECUTION_UNAVAILABLE");});
it("runs Luna on the user's own key in the desktop app, which has no broker",()=>expect(selectAgentTaskBackend(owner,{...native,ALBARQUE_DESKTOP:"1"},{provider:"openai",modelKey:"gpt-6-luna"})).toBe("native"));
