// @vitest-environment node
import {expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({create:vi.fn()}));
vi.mock("./ai-capabilities",()=>({requireAiAccess:vi.fn().mockResolvedValue({})}));
vi.mock("./agent-memory",()=>({prepareAgentMemory:vi.fn().mockResolvedValue("{}"),recentConversationMessages:vi.fn().mockResolvedValue([]),searchAgentMemoryDetailed:vi.fn(),readAgentMemorySource:vi.fn(),approvedAgentMemoryContext:vi.fn()}));
vi.mock("./model-call",async original=>({...await original<object>(),callModel:(await import("./model-call/testing")).modelCalls.callModel}));
vi.mock("./email-drafts",()=>({createStandaloneEmailDraft:m.create,getEmailDraftSnapshot:vi.fn(),savePendingEmailDraftFromManual:vi.fn(),sendEmailDraft:vi.fn(),updateEmailDraft:vi.fn()}));
import {createNativeAgentRuntime} from "./native-agent-runtime";
import {applyManagerEmailActions,type ManagerActionResponse} from "./manager-email-actions";
import {initialWorkspace} from "../sample-workspace";
import {modelCalls} from "./model-call/testing";
const toolNames=(index:number)=>(modelCalls.turns[index].tools??[]).map(t=>t.function.name);
it("carries a real tool-prepared draft through native inference into post-inference persistence",async()=>{
 modelCalls.reset().reply({text:"",toolCalls:[{id:"call",type:"function",function:{name:"save_email_draft",arguments:JSON.stringify({mode:"new",body:"Hello",subject:"Hi",toEmails:["friend@example.test"]})}}]})
 .reply({text:JSON.stringify({reply:"Prepared",citations:[],proposedMutations:[]}),toolCalls:[]});
 const result:ManagerActionResponse=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Draft an email to friend@example.test"},{userId:"owner",idempotencyKey:"turn"});
 expect(result.error).toBeUndefined();expect(result.managerEmailActions).toHaveLength(1);expect(m.create).not.toHaveBeenCalled();expect(toolNames(0)).toContain("send_email_draft");
 const action=result.managerEmailActions![0];expect(action.kind).toBe("save_email_draft");
 m.create.mockImplementation(async(input:{clientDraftId:string})=>({id:input.clientDraftId,subject:"Hi",updatedAt:"2026-11-07T12:00:00Z"}));
 const receipts=await applyManagerEmailActions("owner",result.managerEmailActions!,{message:"Draft an email to friend@example.test"});
 expect(receipts[0]).toMatchObject({status:"draft_saved"});expect(m.create).toHaveBeenCalledWith(expect.objectContaining({userId:"owner",body:"Hello"}));
});
it("does not expose staged write actions to background or inert runs",async()=>{
 modelCalls.reset().always({text:JSON.stringify({reply:"Done",citations:[],proposedMutations:[]}),toolCalls:[]});
 await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Audit"},{userId:"owner",backgroundPrompt:"Read only audit",disableTools:true});
 expect(modelCalls.turns[0].tools).toBeUndefined();
 await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Read facts"},{userId:"owner",usageContext:{taskId:"task"}});
 expect(toolNames(1)).not.toContain("send_email_draft");
});
