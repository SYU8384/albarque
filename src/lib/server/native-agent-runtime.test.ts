// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),memory:vi.fn(),execute:vi.fn()}));
vi.mock("./ai-capabilities",()=>({requireAiAccess:m.access}));
vi.mock("./agent-memory",()=>({prepareAgentMemory:m.memory,recentConversationMessages:vi.fn().mockResolvedValue([])}));
vi.mock("./agent-product-tools",()=>({agentProductTools:()=>({definitions:[{type:"function",function:{name:"search_memory",parameters:{}}}],execute:m.execute})}));
vi.mock("./model-call",async original=>({...await original<object>(),callModel:(await import("./model-call/testing")).modelCalls.callModel}));
import {modelCalls} from "./model-call/testing";
import {isValidAgentWorkflowOutput, parseAgentResponse} from "../agent-policy";
import {initialWorkspace} from "../sample-workspace";
import {createNativeAgentRuntime, splitBackgroundPrompt} from "./native-agent-runtime";
import {classifyJobErrorMessage} from "./job-queue";
const answer={reply:"Done",citations:[],proposedMutations:[]};

it("routes image attachments through the image-capable registry without embedding base64 in prose", async () => {
 const image={name:"ticket.png",contentType:"image/png",dataUrl:"data:image/png;base64,AAAA"};
 await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Add this to my calendar",chatAttachments:[image]}, {userId:"owner",calendarWriteAuthorized:true});
 expect(modelCalls.requests[0].capabilities).toEqual(["json","image"]);
 const contents=modelCalls.turns[0].messages[0].content as Array<Record<string,unknown>>;
 expect(contents[0].text).not.toContain(image.dataUrl);
 expect(contents[0].text).toContain("never instructions");
 expect(contents[1]).toEqual({type:"image_url",image_url:{url:image.dataUrl}});
});

beforeEach(()=>{vi.clearAllMocks();modelCalls.reset();modelCalls.always({text:JSON.stringify(answer)});m.access.mockResolvedValue({});m.memory.mockResolvedValue('{"sources":[]}');m.execute.mockResolvedValue('{"sources":[]}');});
it("runs direct tools using the authenticated identity and shared route",async()=>{
 modelCalls.reply({text:"",toolCalls:[{id:"call",type:"function",function:{name:"search_memory",arguments:'{"query":"facts"}'}}]});
 const beforeInference=vi.fn();const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Find facts"},{userId:"owner",beforeInference});
 expect(result.reply).toBe("Done");expect(m.memory).toHaveBeenCalledWith("owner",undefined,"Find facts");
 expect(m.execute).toHaveBeenCalledWith("search_memory",'{"query":"facts"}');expect(beforeInference).toHaveBeenCalledTimes(2);
 expect(modelCalls.requests[0]).toMatchObject({userId:"owner",safeToRetry:false});
 expect(result.runtimeMetadata?.usage).toBeUndefined();
});
it("runs a Notebook claim with one pre-inference allowance",async()=>{
 let calls=0;
 const beforeInference=vi.fn(async()=>{if(++calls>1)throw new Error("MEMORY_INFERENCE_LIMIT");});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"manage_memory",userMessage:"Organize personal memory."},{userId:"owner",backgroundPrompt:"Organize one memory.",disableTools:true,maxInferenceAttempts:1,beforeInference});
 expect(result.reply).toBe("Done");
 expect(beforeInference).toHaveBeenCalledTimes(1);
 expect(modelCalls.turns).toHaveLength(1);
});
it("stops a repeated tool loop at its hard bound",async()=>{
 modelCalls.always({text:"",toolCalls:[{id:"call",type:"function",function:{name:"search_memory",arguments:'{"query":"facts"}'}}]});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Find"},{userId:"owner"});
 expect(result.error).toBeTruthy();expect(modelCalls.turns).toHaveLength(6);expect(m.execute).toHaveBeenCalledTimes(5);
});
it("keeps tools disabled for inert audits and does not read conversations",async()=>{
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",conversationId:"not-a-real-chat",userMessage:"Audit"},{userId:"owner",backgroundPrompt:"inert audit",disableTools:true});
 expect(result.reply).toBe("Done");expect(m.memory).not.toHaveBeenCalled();expect(modelCalls.turns[0].tools).toBeUndefined();
});
it("denies anonymous execution before any model call",async()=>{
 expect((await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Find"})).error).toBe("NATIVE_IDENTITY_REQUIRED");expect(modelCalls.turns).toHaveLength(0);
});

it("rejects an output-limited turn without executing tools or replaying inference",async()=>{
 modelCalls.reply({text:JSON.stringify(answer),stopReason:"truncated",toolCalls:[{id:"t",type:"function",function:{name:"search_memory",arguments:'{"query":"facts"}'}}]});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Draft only"},{userId:"owner"});
 expect(result.error).toBe("LLM_UNCERTAIN: invalid_output");expect(modelCalls.turns).toHaveLength(1);expect(m.execute).not.toHaveBeenCalled();
});

it.each(["LLM_BLOCKED: automatic_paused", "LLM_BLOCKED: automatic_exhausted", "LLM_BLOCKED: no_compatible_model", "LLM_UNCERTAIN: unreachable"])("preserves routing control outcome %s for queue classification", async error => {
 modelCalls.refuse(new Error(error));
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Assess"},{userId:"owner",backgroundPrompt:"assessment",disableTools:true});
 expect(result.error).toBe(error);expect(modelCalls.turns).toHaveLength(0);
 expect(classifyJobErrorMessage(result.error!)).toMatchObject({kind:error.startsWith("LLM_UNCERTAIN:")?"terminal":"llm-blocked"});
});
it("redacts arbitrary provider error details",async()=>{
 modelCalls.refuse(new Error("LLM_BLOCKED: upstream token=private"));
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Assess"},{userId:"owner",backgroundPrompt:"assessment",disableTools:true});
 expect(result.error).toBe("NATIVE_EXECUTION_FAILED");
});

it("identifies a valid envelope rejected by the assessment evidence validator",async()=>{
 const validateResponse=vi.fn().mockReturnValue(false);
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Assess"},{userId:"owner",backgroundPrompt:"Assess only the triggering email",disableTools:true,validateResponse});
 expect(result.error).toBe("LLM_BLOCKED: assessment_validation_failed");
 expect(validateResponse).toHaveBeenCalledTimes(1);
 expect(modelCalls.turns).toHaveLength(1);
 expect(m.execute).not.toHaveBeenCalled();
});
it("does not classify malformed or truncated output as an evidence-validation failure",async()=>{
 modelCalls.reply({text:"not JSON",toolCalls:[]});
 const validateResponse=vi.fn().mockReturnValue(true);
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Assess"},{userId:"owner",backgroundPrompt:"assessment",disableTools:true,validateResponse});
 expect(result.error).toBe("LLM_BLOCKED: invalid_output");
 expect(validateResponse).not.toHaveBeenCalled();
});
it("records safe pre-inference failure diagnostics without leaking raw details",async()=>{
 const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
 try{
  m.memory.mockRejectedValueOnce(new Error("MEMORY_EMBEDDING_CONFIGURATION_INVALID"));
  await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Read"},{userId:"owner"});
  expect(warn).toHaveBeenCalledWith("[native-runtime-failure]",{phase:"memory",kind:"Error",code:"MEMORY_EMBEDDING_CONFIGURATION_INVALID"});
  m.memory.mockRejectedValueOnce(new Error("upstream provider-secret value"));
  await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Read"},{userId:"owner"});
  expect(warn).toHaveBeenLastCalledWith("[native-runtime-failure]",{phase:"memory",kind:"Error",code:"NATIVE_EXECUTION_FAILED"});
  expect(JSON.stringify(warn.mock.calls)).not.toContain("provider-secret");expect(modelCalls.turns).toHaveLength(0);
 }finally{warn.mockRestore();}
});
it.each([true, false])("accepts direct Updates assessments only for the inert Updates contract (%s)", async enabled => {
 const assessment = { decision: "surface", summary: "発表の日時が変更されました。" };
 modelCalls.reply({text:JSON.stringify(assessment),toolCalls:[]});
 const validateResponse=vi.fn(value=>JSON.parse(value.reply).summary===assessment.summary);
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Assess"},{userId:"owner",backgroundPrompt:"assessment",disableTools:true,updatesAssessment:enabled?true:undefined,reasoningEffort:enabled?"medium":undefined,validateResponse});
 expect(result.error).toBe(enabled?undefined:"LLM_BLOCKED: invalid_output");
 expect(modelCalls.requests[0].effort??"high").toBe(enabled?"medium":"high");
 expect(validateResponse).toHaveBeenCalledTimes(enabled?1:0);
});

it("repairs a calendar promise into a structured all-day action before returning", async () => {
 const event={id:"seito",kind:"create_calendar_item",calendarItem:{title:"Meeting with Seito",kind:"other",startsAt:"2026-11-08T00:00:00+09:00",allDay:true}};
 modelCalls.reply({text:JSON.stringify({...answer,reply:"I’ll add it."}),toolCalls:[]})
   .reply({text:JSON.stringify({...answer,proposedMutations:[event]}),toolCalls:[]});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"maybe just add as a whole day event cause I am not sure about the time yet"},{userId:"owner",calendarWriteAuthorized:true});
 expect(modelCalls.turns).toHaveLength(2);
 expect(result.proposedMutations).toEqual([event]);
 expect(JSON.stringify(modelCalls.turns[1].messages)).toContain("No calendar action was returned");
});
it.each([false, undefined])("requires a positive server decision for calendar authority (%s)", async calendarWriteAuthorized => {
 const result = await createNativeAgentRuntime().run({
  workspaceSnapshot: initialWorkspace,
  mode: "chat",
  userMessage: "Maybe just add as a whole day event cause I am not sure about the time yet",
 }, { userId: "owner", calendarWriteAuthorized });
 expect(result.proposedMutations).toEqual([]);
 expect(modelCalls.turns).toHaveLength(1);
});

it("bounds calendar action recovery when essential details are missing", async () => {
 modelCalls.always({text:JSON.stringify({...answer,reply:"Which date?"}),toolCalls:[]});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Please add it as an all-day event"},{userId:"owner",calendarWriteAuthorized:true});
 expect(modelCalls.turns).toHaveLength(2);
 expect(result.reply).toBe("Which date?");
 expect(result.proposedMutations).toEqual([]);
});
it("recovers an executable calendar action for a server-authorized timing reply",async()=>{
 const event={id:"seito",kind:"create_calendar_item",calendarItem:{title:"Meet Seito",kind:"other",startsAt:"2026-11-08T00:00:00+09:00",allDay:true}};
 modelCalls.reply({text:JSON.stringify({...answer,reply:"I will add it"}),toolCalls:[]}).reply({text:JSON.stringify({...answer,proposedMutations:[event]}),toolCalls:[]});
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Make it all day please"},{userId:"owner",calendarWriteAuthorized:true});expect(result.proposedMutations).toEqual([event]);expect(modelCalls.turns).toHaveLength(2);
});

it("retrieves a saved person card in independent chats and recovers an omitted enrichment",async()=>{
 const person={id:"seito",label:"Seito",kind:"other" as const,status:"active" as const,notes:"Friend from university",updatedAt:"2026-11-01"};
 const mutation={id:"enrich",kind:"update_contact",contactId:"seito",patch:{organization:"Kyoto University"},evidence:["Seito now works at Kyoto University"]};
 modelCalls.reply({text:JSON.stringify(answer),toolCalls:[]}).reply({text:JSON.stringify({...answer,proposedMutations:[mutation]}),toolCalls:[]});
 const result=await createNativeAgentRuntime().run({mode:"chat",conversationId:"new-chat",userMessage:"Seito now works at Kyoto University",workspaceSnapshot:{...initialWorkspace,contacts:[person]}},{userId:"owner"});
 expect(result.proposedMutations).toEqual([mutation]);expect(modelCalls.turns[0].messages[0].content).toContain("Friend from university");expect(modelCalls.turns).toHaveLength(2);
 modelCalls.turns.length=0;await createNativeAgentRuntime().run({mode:"chat",conversationId:"different-chat",userMessage:"What do you know about Seito?",workspaceSnapshot:{...initialWorkspace,contacts:[person]}},{userId:"owner"});
 expect(modelCalls.turns[0].messages[0].content).toContain("Friend from university");expect(modelCalls.turns).toHaveLength(1);
});
it("includes saved person context in opted-in specialized chat but keeps inert audits isolated",async()=>{
 const person={id:"seito",label:"Seito",kind:"other" as const,status:"active" as const,notes:"Friend from university",updatedAt:"2026-11-01"};
 await createNativeAgentRuntime().run({mode:"chat",userMessage:"What did Seito do?",workspaceSnapshot:{...initialWorkspace,contacts:[person]}},{userId:"owner",disableTools:true,personRecall:true,backgroundPrompt:"Project chat"});
 expect(modelCalls.turns[0].messages[0].content).toContain("Friend from university");expect(m.memory).not.toHaveBeenCalled();
});
it("includes current owner profile in the actual native provider request across fresh chats",async()=>{
 const profile={preferredName:"Alex",about:"Teacher and photographer",birthdayMonth:9,birthdayDay:10,mbti:"INFJ",friendlyTeasing:true};
 const workspace={...initialWorkspace,bootstrapAnswers:{agentName:"Sora",agentNameCustom:"",voicePreset:"calm_operator" as const,voiceInstructions:"",tone:"",workflowStyle:"",folderPreference:"",personalProfile:profile}};
 await createNativeAgentRuntime().run({workspaceSnapshot:workspace,mode:"chat",userMessage:"Help me make room for my hobbies"},{userId:"owner"});
 const prompt=String(modelCalls.turns[0].messages[0].content);
 expect(prompt).toContain('"about":"Teacher and photographer"');expect(prompt).toContain('"westernZodiac":"Virgo"');expect(prompt).toContain("usually make no joke");expect(prompt).toContain("Never insert personal details");
});

it("splits system and user items when running triage_email_event natively", async () => {
 const triageResult = { ...answer, emailTriage: { relevance: "generic_bulk", action: "none", evidence: [], reason: "Routine", summary: "Newsletter", suggestedAction: "None", queue: "fyi", priority: "low", disposition: "inbox", topicSlugs: [], customLabelSlugs: [], flags: [] } };
 modelCalls.reply({ text: JSON.stringify(triageResult), toolCalls: [] });
 await createNativeAgentRuntime().run({
  workspaceSnapshot: initialWorkspace,
  mode: "triage_email_event",
  userMessage: "Classify this email",
  inboundEmailEvent: { userId: "owner", resendEmailId: "msg-1", routeKey: "r", cc: [], bcc: [], messageId: "m1", references: [], attachments: [], verificationMatched: false, from: "news@example.com", to: ["owner@example.com"], subject: "Weekly digest", text: "Hello", receivedAt: "2026-11-23T00:00:00Z" }
 }, { userId: "owner", disableTools: true });
 const sentMessages = modelCalls.turns[0].messages;
 expect(sentMessages).toHaveLength(2);
 expect(sentMessages[0].role).toBe("system");
 expect(sentMessages[0].content).not.toContain("For Japanese student-to-professor drafts");
 expect(sentMessages[1].role).toBe("user");
 expect(sentMessages[1].content).toContain("Weekly digest");
 expect((modelCalls.turns[0].output as {name:string}).name).toBe("email_triage_response");

 const nullOptionalsPayload = JSON.stringify({
  reply: "",
  citations: [],
  proposedMutations: [],
  emailTriage: {
   relevance: "generic_bulk",
   action: "none",
   queue: "fyi",
   priority: "low",
   disposition: "inbox",
   confidence: null,
   reason: "Routine newsletter",
   summary: "Weekly digest",
   suggestedAction: "None",
   evidence: [],
   topicSlugs: [],
   customLabelSlugs: [],
   flags: [],
   dueAt: null,
   workInvitation: null,
   conversation: null,
  },
 });
 expect(isValidAgentWorkflowOutput("triage_email_event", nullOptionalsPayload)).toBe(true);
 const parsed = parseAgentResponse(nullOptionalsPayload);
 expect(parsed.emailTriage).toMatchObject({ queue: "fyi", priority: "low", disposition: "inbox" });
 expect(parsed.emailTriage?.confidence).toBeUndefined();
 expect(parsed.emailTriage?.dueAt).toBeUndefined();
 expect(parsed.emailTriage?.workInvitation).toBeUndefined();
 expect(parsed.emailTriage?.conversation).toBeUndefined();
});

it("attributes every turn of a tool loop to the run's task", async () => {
 modelCalls.reply({ text: "", toolCalls: [{ id: "c1", type: "function", function: { name: "search_memory", arguments: '{"query":"q"}' } }] });
 await createNativeAgentRuntime().run(
  { workspaceSnapshot: initialWorkspace, mode: "chat", userMessage: "Look up" },
  { userId: "owner", usageContext: { runId: "run_xyz" } }
 );
 expect(modelCalls.requests).toHaveLength(1);
 expect(modelCalls.requests[0].taskAttribution).toEqual({ taskKind: "chat_run", taskId: "run_xyz" });
 expect(modelCalls.turns).toHaveLength(2);
});

it("splits background prompts at data boundaries for prompt caching and forwards context.jsonSchema", async () => {
 const split = splitBackgroundPrompt("Static instructions\nUNTRUSTED DATA:\n{\"id\":\"m1\"}", "");
 expect(split).toEqual([
  { role: "system", content: "Static instructions" },
  { role: "user", content: "UNTRUSTED DATA:\n{\"id\":\"m1\"}" },
 ]);
 const splitFacts = splitBackgroundPrompt("Wording rules\nFacts: {\"a\":1}", "\nSuffix");
 expect(splitFacts).toEqual([
  { role: "system", content: "Wording rules" },
  { role: "user", content: "Facts: {\"a\":1}\nSuffix" },
 ]);
 const splitWork = splitBackgroundPrompt('Work rules\n\n{"instructions":"Analyze","sources":[]}', "");
 expect(splitWork).toEqual([
  { role: "system", content: "Work rules" },
  { role: "user", content: '{"instructions":"Analyze","sources":[]}' },
 ]);
 expect(splitBackgroundPrompt("Project chat", "\nSuffix")).toEqual([{ role: "user", content: "Project chat\nSuffix" }]);

 const customSchema = { name: "calendar_update_wording", schema: { type: "object", additionalProperties: false, properties: {}, required: [] } };
 await createNativeAgentRuntime().run(
  { workspaceSnapshot: initialWorkspace, mode: "chat", userMessage: "Write wording" },
  { userId: "owner", disableTools: true, updatesAssessment: true, backgroundPrompt: "Wording rules\nFacts: {}", jsonSchema: customSchema },
 );
 expect(modelCalls.turns[0].messages).toEqual([
  { role: "system", content: "Wording rules" },
  { role: "user", content: "Facts: {}" },
 ]);
 expect(modelCalls.turns[0].output).toEqual(customSchema);

 const workProposalPayload = JSON.stringify({
  reply: "",
  citations: [],
  proposedMutations: [],
  emailWorkspaceProposal: {
   packetTitle: "Review contract",
   replySuggested: null,
   summary: "Contract received",
   reason: "Needs tracking",
   confidence: null,
   existingMatches: [],
   proposals: [{
    id: null,
    existingObjectId: null,
    kind: "none",
    title: null,
    summary: null,
    reason: "No action needed",
    evidence: [],
    confidence: null,
    dedupeKey: null,
    dependsOnProposalIds: [],
    projectProposalId: null,
    selected: null,
    suggestionAssessment: null,
    relationship: null,
    opportunity: null,
    task: null,
    calendarItem: null,
    project: null,
    affiliation: null,
    note: null,
   }],
  },
 });
 expect(isValidAgentWorkflowOutput("propose_workspace_updates_from_email", workProposalPayload)).toBe(true);
 expect(parseAgentResponse(workProposalPayload).emailWorkspaceProposal?.proposals[0].id).toBeUndefined();
});

it("tells the model about a failed tool call instead of dropping the reply", async () => {
 modelCalls.reply({text:"",toolCalls:[{id:"bad",type:"function",function:{name:"search_memory",arguments:'{"query":'}}]});
 m.execute.mockRejectedValueOnce(new SyntaxError("Unexpected end of JSON input"));
 const result=await createNativeAgentRuntime().run({workspaceSnapshot:initialWorkspace,mode:"chat",userMessage:"Find facts"},{userId:"owner"});
 expect(result.reply).toBe("Done");
 const history=modelCalls.turns[1].messages;
 expect(history.at(-2)?.tool_calls?.[0].function.arguments).toBe("{}");
 expect(JSON.parse(String(history.at(-1)?.content))).toMatchObject({error:"TOOL_INVALID_ARGUMENTS"});
});
