import { describe, expect, it, vi } from "vitest";
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: vi.fn() }));
vi.mock("./openclaw-bindings", () => ({ ensureOpenClawUserBinding: vi.fn() }));
vi.mock("./ai-capabilities", () => ({ requireAiAccess: vi.fn() }));
vi.mock("./email-account-policy", () => ({ assertEmailAutomationCurrent: vi.fn() }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: vi.fn() }));
import { resolveAgentInvocation } from "./agent-invocation";
import { initialWorkspace } from "../sample-workspace";
import type { AgentRuntime } from "../agent-runtime";
const bad = "Subject: 勤務時間について\nTo: professor@example.invalid\n\n森田先生\n\n週9時間から週5時間への変更について、それ}^{-—} -\nご署名(orBabylon)が必要かどうか\nご返答したい Sparrow的都是olybelowthoughtPhoibniz Rooney。\n\n林文\n桜庭大学大学院都市科学研究科";
const clean = bad.replace("それ}^{-—} -", "ご相談申し上げます。").replace("(orBabylon)", "").replace(" Sparrow的都是olybelowthoughtPhoibniz Rooney", "と考えております");
const auditEdit = (before: string, after: string) => ({verified:true,edits:[{kind:"language",before,after}],uncertainties:[]});
const answer = (text: string) => ({ reply: "For review:\n\n```email\n"+text+"\n```", citations: [], proposedMutations: [] });
async function fixture(run: ReturnType<typeof vi.fn>) {
 return resolveAgentInvocation("owner", { runtime: { id:"openclaw",run } as AgentRuntime, workspace:{...initialWorkspace,localePreference:"en"}, binding:{agentId:"bound-agent",workspaceSlug:"owner"} as never });
}
describe("generated email quality boundary", () => {
 it("repairs the observed Japanese corruption once without replaying tools or changing other response fields", async () => {
  const original={...answer(bad),conversationTitle:"Contract hours",memoryWrites:[]};
  const run=vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean)]}),citations:[],proposedMutations:[{kind:"untrusted"}]});
  const result=await (await fixture(run)).run({mode:"chat",userMessage:"Draft an email"},{automaticInference:false,timeoutMs:90000});
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1][1]).toMatchObject({disableTools:true,maxInferenceAttempts:1,userId:"owner",openClawAgentId:"bound-agent",automaticInference:false});
  expect(run.mock.calls[1][1].backgroundPrompt).toContain("UNTRUSTED DRAFT DATA");
  expect(run.mock.calls[1][0].conversationId).toMatch(/^email-quality:/);
  expect(result.reply).toContain(clean);expect(result.reply).not.toContain("Babylon");
  expect(result.conversationTitle).toBe("Contract hours");expect(result.proposedMutations).toEqual([]);
 });
 it("always audits even fluent multilingual professional text", async () => {
  const run=vi.fn().mockResolvedValueOnce(answer("石田先生\n\nAlbarqueのAPIとRA契約（K20269K0029）についてご相談です。\n\nよろしくお願いいたします。\n\n林文")).mockResolvedValueOnce({reply:JSON.stringify({drafts:[{verified:true,edits:[],uncertainties:[]}]}),citations:[],proposedMutations:[]});
  await (await fixture(run)).run({mode:"chat",userMessage:"Draft"});expect(run).toHaveBeenCalledTimes(2);
 });
 it("retains and flags the original when repair fails or changes protected details", async () => {
  for(const repaired of [{error:"unreachable",reply:"",citations:[],proposedMutations:[]},{reply:JSON.stringify({drafts:[auditEdit(bad,clean.replace("週9時間","週8時間"))]}),citations:[],proposedMutations:[]}]) {
   const run=vi.fn().mockResolvedValueOnce(answer(bad)).mockResolvedValue(repaired);
   const result=await (await fixture(run)).run({mode:"chat",userMessage:"Draft"});
   expect(run).toHaveBeenCalledTimes(3);expect(result.reply).toContain(bad);expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain("Email draft needs review");
  }
 });
 it("keeps decision placeholders flagged without guessing a decision", async () => {
  const run=vi.fn().mockResolvedValueOnce(answer("Dear Professor,\n\n[Your decision needed]\n\nBest,\nTest User")).mockResolvedValueOnce({reply:JSON.stringify({drafts:[{verified:false,edits:[],uncertainties:["Decision remains unknown"]}]}),citations:[],proposedMutations:[]});
  const result=await (await fixture(run)).run({mode:"chat",userMessage:"Draft"});expect(run).toHaveBeenCalledTimes(2);expect(result.emailDraftReview?.needsReview).toBe(true);
 });
 it("also checks structured email generation and ignores repair mutations", async () => {
  const original={reply:undefined as never,citations:[],proposedMutations:[],emailDraft:{summary:"Review",suggestedReply:bad,actionItems:[]}};
  const run=vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean)]}),citations:[],proposedMutations:[]});
  const result=await (await fixture(run)).run({mode:"process_email_event",userMessage:"Draft"},{disableTools:true});
  expect(run).toHaveBeenCalledTimes(2);expect(result.emailDraft?.suggestedReply).toBe(clean);expect(result.reply).not.toContain("undefined");
 });
 it("never applies rejected signature, recipient or layout edits across the bounded retry",async()=>{
  for(const replacement of [clean.replace("桜庭大学大学院都市科学研究科","Other University"),clean.replace("professor@example.invalid","other@example.invalid"),clean.replace("森田先生\n\n","森田先生\n")]){
   const run=vi.fn().mockResolvedValueOnce(answer(bad)).mockResolvedValue({reply:JSON.stringify({drafts:[auditEdit(bad,replacement)]}),citations:[],proposedMutations:[]});
   const result=await(await fixture(run)).run({mode:"chat",userMessage:"Draft"});expect(run).toHaveBeenCalledTimes(3);expect(result.reply).toContain(bad);expect(result.emailDraftReview?.needsReview).toBe(true);expect(result.reply).toContain("Email draft needs review");
  }
 });
 it("uses separate automatic accounting and records the repair attempt",async()=>{
  const run=vi.fn().mockResolvedValueOnce(answer(bad)).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean)]}),citations:[],proposedMutations:[]});
  await(await fixture(run)).run({mode:"process_email_event",userMessage:"Draft"},{automaticInference:{source:"job",key:"revision-1"}});
  // Chat-style previews are only inspected in chat; structured draft jobs are below.
  expect(run).toHaveBeenCalledTimes(1);
  const structured=vi.fn().mockResolvedValueOnce({...answer(""),emailDraft:{summary:"Review",suggestedReply:bad,actionItems:[]}}).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean)]}),citations:[],proposedMutations:[]});
  await(await fixture(structured)).run({mode:"process_email_event",userMessage:"Draft"},{automaticInference:{source:"job",key:"revision-1"}});
  expect(structured.mock.calls[1][1].automaticInference).toEqual({source:"job:email-quality",key:"revision-1:v4:1"});
 });
 it("preserves prose following a repaired fence and repairs multiple drafts in order",async()=>{
  const original={...answer(bad),reply:answer(bad).reply+"\nNext steps.\n\n"+answer(bad).reply};
  const run=vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean),auditEdit(bad,clean)]}),citations:[],proposedMutations:[]});
  const result=await(await fixture(run)).run({mode:"chat",userMessage:"Draft"});expect(run).toHaveBeenCalledTimes(2);expect(result.reply).toContain("```\nNext steps.");expect(result.reply.match(/Subject: 勤務時間について/g)).toHaveLength(2);
 });
 it("flags a truncated email fence instead of silently treating it as a complete draft",async()=>{
  const run=vi.fn().mockResolvedValue({...answer(""),reply:"```email\nDear Professor,\n\nHello"});
  const result=await(await fixture(run)).run({mode:"chat",userMessage:"Draft"});expect(run).toHaveBeenCalledTimes(1);expect(result.reply).toContain("incomplete draft formatting");
 });
 it("uses a separate automatic inference key and will not retry after its deadline",async()=>{
  const run=vi.fn().mockResolvedValue(answer(bad));
  await(await fixture(run)).run({mode:"chat",userMessage:"Draft"},{timeoutMs:1});expect(run).toHaveBeenCalledTimes(1);
 });
});
describe("slow complete-email review regression",()=>{
 it("lets the observed slow Ishida review finish within the parent deadline and records its parent identity",async()=>{
  vi.useFakeTimers();
  try {
   const complete="Subject: RAのご提案について\n\n石田先生\n\nRAのお話をいただきありがとうございます。勤務時間を確認しております。雇用申請書は未署名・未提出です。\n\nよろしくお願いいたします。\n\n山田 太郎\n青葉大学大学院都市科学研究科\nstudent@example.invalid";
   const run=vi.fn().mockImplementationOnce(async()=>{vi.advanceTimersByTime(111610);return answer(complete);}).mockImplementationOnce(async(_payload,context)=>context.timeoutMs>=90000?{reply:JSON.stringify({drafts:[{verified:true,edits:[],uncertainties:["Cap is unconfirmed"]}]}),citations:[],proposedMutations:[],runtimeMetadata:{model:"minimax/MiniMax-M3.1-Flash",responseId:"review-success"}}:{reply:"",error:"unreachable",citations:[],proposedMutations:[]});
   const result=await(await fixture(run)).run({mode:"chat",userMessage:"The cap is unconfirmed. The form is unsigned.",clientTurnId:"parent-turn"},{timeoutMs:240000,automaticInference:false,usageContext:{runId:"parent-run"}});
   expect(run.mock.calls[1][1].timeoutMs).toBeGreaterThanOrEqual(90000);
   expect(result).toMatchObject({emailDraftCheck:{status:"completed",reviewedDrafts:1,responseId:"review-success"}});
   expect(result.emailDraftReview?.needsReview).toBe(true);
   const {recordAgentUsageEvent}=await import("./agent-usage");
   expect(recordAgentUsageEvent).toHaveBeenLastCalledWith(expect.objectContaining({contextIds:{clientTurnId:"parent-turn",runId:"parent-run"},success:true}));
  } finally {vi.useRealTimers();}
 });
});
it("retries only the inert review with distinct accounting and remaining parent time",async()=>{
 vi.useFakeTimers();
 try {
  const run=vi.fn().mockImplementationOnce(async()=>{vi.advanceTimersByTime(85206);return answer(clean);}).mockImplementationOnce(async()=>{vi.advanceTimersByTime(120805);return {reply:"",error:"unreachable",citations:[],proposedMutations:[]};}).mockResolvedValueOnce({reply:JSON.stringify({drafts:[{verified:true,edits:[],uncertainties:[]}]}),citations:[],proposedMutations:[]});
  const result=await(await fixture(run)).run({mode:"chat",userMessage:"The draft is a consultation, not an agreement.",clientTurnId:"retry-turn"},{timeoutMs:300000,automaticInference:{source:"job",key:"revision-2"}});
  expect(run).toHaveBeenCalledTimes(3);
  expect(run.mock.calls[1][1]).toMatchObject({disableTools:true,maxInferenceAttempts:1,automaticInference:{key:"revision-2:v4:1"},usageContext:{clientTurnId:"retry-turn",reviewAttempt:"1"}});
  expect(run.mock.calls[2][1]).toMatchObject({disableTools:true,maxInferenceAttempts:1,automaticInference:{key:"revision-2:v4:2"},usageContext:{clientTurnId:"retry-turn",reviewAttempt:"2"}});
  expect(run.mock.calls[2][1].backgroundPrompt).toContain("Repeat audit:");
  expect(run.mock.calls[2][1].timeoutMs).toBeLessThanOrEqual(93989);
  expect(result.emailDraftCheck).toMatchObject({status:"completed",attempts:2,reviewedDrafts:1});
 } finally {vi.useRealTimers();}
});

it("reviews and repairs tool-prepared saved draft bodies before they reach persistence",async()=>{
 const original={reply:"Prepared",citations:[],proposedMutations:[],managerEmailActions:[{kind:"save_email_draft",mode:"new",body:bad,clientDraftId:"11111111-1111-4111-8111-111111111111"}]};
 const run=vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce({reply:JSON.stringify({drafts:[auditEdit(bad,clean)]}),citations:[],proposedMutations:[]});
 const result=await (await fixture(run)).run({mode:"chat",userMessage:"Draft an email"},{timeoutMs:90000}) as import("./manager-email-actions").ManagerActionResponse;
 expect(run).toHaveBeenCalledTimes(2);expect(result.managerEmailActions?.[0]).toMatchObject({body:clean});expect(result.emailDraftCheck?.status).toBe("completed");
});
