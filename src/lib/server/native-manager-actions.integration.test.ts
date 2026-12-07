// @vitest-environment node
import {expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({call:vi.fn(),create:vi.fn()}));
vi.mock("./ai-capabilities",()=>({requireAiAccess:vi.fn().mockResolvedValue({})}));
vi.mock("./agent-memory",()=>({prepareAgentMemory:vi.fn().mockResolvedValue("{}"),searchAgentMemoryDetailed:vi.fn(),readAgentMemorySource:vi.fn(),approvedAgentMemoryContext:vi.fn()}));
vi.mock("./direct-provider",async original=>({...await original<typeof import("./direct-provider")>(),callDirectModel:m.call}));
vi.mock("./llm-routing",async original=>({...await original<typeof import("./llm-routing")>(),runWithLlmRouting:async(options:{invoke:(s:unknown)=>Promise<{value:unknown}>})=>{const selection={connection:{id:"account",runtime_ref:"account"},model:{id:"model",model_key:"model"},modelRef:"provider/model",routeVersion:1};return {value:(await options.invoke(selection)).value,selection};}}));
vi.mock("./email-drafts",()=>({createStandaloneEmailDraft:m.create,getEmailDraftSnapshot:vi.fn(),savePendingEmailDraftFromManual:vi.fn(),sendEmailDraft:vi.fn(),updateEmailDraft:vi.fn()}));
import {createNativeAgentRuntime} from "./native-agent-runtime";
import {applyManagerEmailActions,type ManagerActionResponse} from "./manager-email-actions";
import {initialWorkspace} from "../sample-workspace";
const env={ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({account:{baseUrl:"https://provider.test/v1",apiKey:"fixture"}})};
it("carries a real tool-prepared draft through native inference into post-inference persistence",async()=>{
 m.call.mockResolvedValueOnce({text:"",toolCalls:[{id:"call",type:"function",function:{name:"save_email_draft",arguments:JSON.stringify({mode:"new",body:"Hello",subject:"Hi",toEmails:["friend@example.test"]})}}]})
 .mockResolvedValueOnce({text:JSON.stringify({reply:"Prepared",citations:[],proposedMutations:[]}),toolCalls:[]});
 const result:ManagerActionResponse=await createNativeAgentRuntime(env).run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Draft an email to friend@example.test"},{userId:"owner",idempotencyKey:"turn"});
 expect(result.error).toBeUndefined();expect(result.managerEmailActions).toHaveLength(1);expect(m.create).not.toHaveBeenCalled();expect(m.call.mock.calls[0][0].tools.map((t:{function:{name:string}})=>t.function.name)).toContain("send_email_draft");
 const action=result.managerEmailActions![0];expect(action.kind).toBe("save_email_draft");
 m.create.mockImplementation(async(input:{clientDraftId:string})=>({id:input.clientDraftId,subject:"Hi",updatedAt:"2026-11-07T12:00:00Z"}));
 const receipts=await applyManagerEmailActions("owner",result.managerEmailActions!,{message:"Draft an email to friend@example.test"});
 expect(receipts[0]).toMatchObject({status:"draft_saved"});expect(m.create).toHaveBeenCalledWith(expect.objectContaining({userId:"owner",body:"Hello"}));
});
it("does not expose staged write actions to background or inert runs",async()=>{
 m.call.mockReset().mockResolvedValue({text:JSON.stringify({reply:"Done",citations:[],proposedMutations:[]}),toolCalls:[]});
 await createNativeAgentRuntime(env).run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Audit"},{userId:"owner",backgroundPrompt:"Read only audit",disableTools:true});
 expect(m.call.mock.calls[0][0].tools).toBeUndefined();
 await createNativeAgentRuntime(env).run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Read facts"},{userId:"owner",usageContext:{taskId:"task"}});
 expect(m.call.mock.calls[1][0].tools.map((t:{function:{name:string}})=>t.function.name)).not.toContain("send_email_draft");
});
