import { expect, it, vi } from "vitest";
vi.mock("./server/model-call",async original=>({...await original<object>(),callModel:(await import("./server/model-call/testing")).modelCalls.callModel}));
import { modelCalls } from "./server/model-call/testing";
vi.mock("./server/ai-capabilities",()=>({requireAiAccess:vi.fn()}));
import { selectAgentRuntime } from "./agent-runtime";
import { initialWorkspace } from "./sample-workspace";
it("retains usage and request identity from a rejected inference without returning its content",async()=>{
 const runtimeMetadata={usage:{inputTokens:100,outputTokens:20,totalTokens:120,raw:{}},requestId:"request-failed"};
 modelCalls.reset().refuse(Object.assign(new Error("LLM_BLOCKED: invalid_output"),{lastValue:{reply:"private rejected content",runtimeMetadata}}));
 const runtime=selectAgentRuntime({ALBARQUE_AGENT_RUNTIME:"openclaw",OPENCLAW_GATEWAY_URL:"https://gateway.invalid"});
 const response=await runtime.run({mode:"chat",userMessage:"fixture",workspaceSnapshot:initialWorkspace});
 expect(response.error).toBe("LLM_BLOCKED: invalid_output");
 expect(response.runtimeMetadata).toEqual(runtimeMetadata);
 expect(JSON.stringify(response)).not.toContain("private rejected content");
});
