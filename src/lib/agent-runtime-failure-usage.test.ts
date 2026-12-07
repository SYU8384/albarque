import { expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({route:vi.fn()}));
vi.mock("./server/llm-routing",()=>({runWithLlmRouting:mocks.route,LlmCallFailure:class extends Error{}}));
vi.mock("./server/ai-capabilities",()=>({requireAiAccess:vi.fn()}));
import { selectAgentRuntime } from "./agent-runtime";
import { initialWorkspace } from "./sample-workspace";
it("retains usage and request identity from a rejected inference without returning its content",async()=>{
 const runtimeMetadata={usage:{inputTokens:100,outputTokens:20,totalTokens:120,raw:{}},requestId:"request-failed"};
 mocks.route.mockRejectedValue(Object.assign(new Error("LLM_BLOCKED: invalid_output"),{lastValue:{reply:"private rejected content",runtimeMetadata}}));
 const runtime=selectAgentRuntime({ALBARQUE_AGENT_RUNTIME:"openclaw",OPENCLAW_GATEWAY_URL:"https://gateway.invalid"});
 const response=await runtime.run({mode:"chat",userMessage:"fixture",workspaceSnapshot:initialWorkspace});
 expect(response.error).toBe("LLM_BLOCKED: invalid_output");
 expect(response.runtimeMetadata).toEqual(runtimeMetadata);
 expect(JSON.stringify(response)).not.toContain("private rejected content");
});
