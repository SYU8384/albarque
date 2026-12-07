import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { useBootstrapWorkflow } from "./use-bootstrap-workflow";
afterEach(()=>vi.unstubAllGlobals());
it("persists manually entered setup preferences without calling the agent",async()=>{
 const answers={agentName:"Manual workspace"};
 const core={loadedWorkspace:{notes:[]},userDisplayName:"",savedProfileDisplayName:{current:""},bootstrapAnswers:answers,bootstrapStep:"creator",setWorkspace:vi.fn(),replaceWorkspace:vi.fn(),setAgentBusy:vi.fn(),setAgentStatus:vi.fn(),tBootstrapStatus:(key:string)=>key,patchWorkspaceSettings:vi.fn().mockResolvedValue({})};
 const agent={callAgent:vi.fn()};
 const transport=createMemoryTransport({workspaceOps:{capabilities:{ai:{available:true,permitted:true} as never}},desk:{"workspace.manualSetup":{workspace:{notes:[],onboardingComplete:true}}}});
 const {result}=renderHook(()=>useBootstrapWorkflow(core as never,agent as never),{wrapper:({children})=><ProductTransportProvider transport={transport}>{children}</ProductTransportProvider>});
 await act(async()=>{await result.current.useBasicSetup();});
 expect(core.patchWorkspaceSettings).toHaveBeenCalledWith({bootstrapAnswers:answers,bootstrapStep:"creator"},{replace:false});
 expect(transport.callsOf("workspaceOps.workspace.capabilities")).toHaveLength(0);
 expect(agent.callAgent).not.toHaveBeenCalled();
 expect(transport.callsOf("desk.workspace.manualSetup")).toHaveLength(1);
 expect(core.replaceWorkspace).toHaveBeenCalledWith({notes:[],onboardingComplete:true});
});
