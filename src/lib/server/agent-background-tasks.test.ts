// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),run:vi.fn(),resolve:vi.fn(),verify:vi.fn(),poll:vi.fn(),prompt:vi.fn(),interrupt:vi.fn(),hasPrompt:vi.fn(),selectBackend:vi.fn(),recordSpend:vi.fn()}));
vi.mock("./llm-admin-store",()=>({getLlmSnapshot:async()=>({connections:[],models:[],routes:[]})}));
vi.mock("./agent-task-routing",()=>({selectAgentTaskBackend:m.selectBackend}));
vi.mock("./ai-capabilities",()=>({requireAiAccess:m.access}));
vi.mock("./native-agent-runtime",()=>({createNativeAgentRuntime:()=>({id:"native",run:m.run})}));
vi.mock("./agent-invocation",()=>({resolveAgentInvocation:m.resolve}));
vi.mock("./workspace-store",()=>({getWorkspaceForUser:async()=>({})}));
vi.mock("./agent-usage",()=>({recordAgentUsageEvent:vi.fn()}));
vi.mock("./task-spend-store",()=>({recordTaskSpendStep:m.recordSpend}));
vi.mock("./opencode-executor",()=>({openCodeTenant:()=>({}),openCodeTaskIds:()=>({sessionId:"ses_test",messageId:"msg_test"}),openCodeExecutor:()=>({verify:m.verify,poll:m.poll,prompt:m.prompt,interrupt:m.interrupt,hasPrompt:m.hasPrompt})}));
import {processClaimedAgentTask,enqueueAgentTask,listAgentTasks,taskInput,type TaskRow} from "./agent-background-tasks";
const id="11111111-1111-4111-8111-111111111111";
function row(patch:Partial<TaskRow>={}):TaskRow{return {id,user_id:"owner",conversation_id:id,parent_id:null,client_task_id:"stable",title:"Task",prompt:"Research",backend:"native",status:"running",progress:"Working",result_payload:null,error_code:null,runtime_session_id:null,runtime_config:null,runtime_prompt_started_at:null,runtime_prompt_confirmed_at:null,llm_lease_id:null,lease_token:id,lease_expires_at:new Date(Date.now()+270000).toISOString(),deadline_at:new Date(Date.now()+1800000).toISOString(),created_at:"now",updated_at:"now",...patch};}
function db(){const rpc=vi.fn().mockResolvedValue({data:true,error:null});const q:any={update:vi.fn(()=>q),eq:vi.fn(()=>q),in:vi.fn(()=>q),gt:vi.fn(()=>q),select:vi.fn(()=>q),maybeSingle:vi.fn().mockResolvedValue({data:null,error:null}),order:vi.fn(()=>q),limit:vi.fn(()=>q),then:(resolve:any)=>Promise.resolve(resolve({data:[{id}],error:null}))};return {rpc,from:vi.fn(()=>q)};}
beforeEach(()=>{vi.clearAllMocks();m.access.mockResolvedValue({});m.selectBackend.mockReturnValue("native");m.resolve.mockResolvedValue({run:m.run});m.run.mockResolvedValue({reply:"Done",citations:[],proposedMutations:[]});m.verify.mockResolvedValue(undefined);m.poll.mockResolvedValue({state:"running"});m.recordSpend.mockResolvedValue(undefined);});
it("never repeats a native execution whose outcome was lost",async()=>{
 const storage=db();await processClaimedAgentTask(row({runtime_prompt_started_at:"previous"}),storage as never);
 expect(m.run).not.toHaveBeenCalled();expect(storage.rpc).toHaveBeenCalledWith("om_finish_agent_task",expect.objectContaining({p_status:"interrupted",p_error:"NATIVE_OUTCOME_UNKNOWN"}));
});
it("fences before execution and passes through the shared draft guard seam",async()=>{
 const storage=db();await processClaimedAgentTask(row(),storage as never);
 expect(m.resolve).toHaveBeenCalledWith("owner",expect.objectContaining({runtime:expect.objectContaining({id:"native"})}));
 expect(m.run).toHaveBeenCalledTimes(1);expect(storage.from).toHaveBeenCalledWith("agent_background_tasks");
 expect(storage.rpc).toHaveBeenLastCalledWith("om_finish_agent_task",expect.objectContaining({p_token:id,p_status:"succeeded"}));
});
it("cancels queued-for-recovery work without starting inference",async()=>{
 const storage=db();await processClaimedAgentTask(row({status:"cancel_requested"}),storage as never);
 expect(m.run).not.toHaveBeenCalled();expect(storage.rpc).toHaveBeenCalledWith("om_finish_agent_task",expect.objectContaining({p_status:"canceled"}));
});
it("polls a durable OpenCode session without sending another prompt",async()=>{
 const storage=db();await processClaimedAgentTask(row({backend:"opencode",runtime_session_id:"ses_test",runtime_prompt_started_at:"started",runtime_prompt_confirmed_at:"confirmed"}),storage as never);
 expect(m.verify).toHaveBeenCalledWith("ses_test",id,"owner");expect(m.poll).toHaveBeenCalledWith("ses_test");expect(m.prompt).not.toHaveBeenCalled();
});
it("marks an unconfirmed remote admission interrupted rather than replaying",async()=>{
 m.hasPrompt.mockResolvedValue(false);const storage=db();await processClaimedAgentTask(row({backend:"opencode",runtime_session_id:"ses_test",runtime_prompt_started_at:"started"}),storage as never);
 expect(m.prompt).not.toHaveBeenCalled();expect(m.interrupt).toHaveBeenCalledWith("ses_test");expect(storage.rpc).toHaveBeenCalledWith("om_finish_agent_task",expect.objectContaining({p_status:"interrupted"}));
});
it("preserves a recoverable remote session through transport loss",async()=>{
 m.verify.mockRejectedValue(new Error("OPENCODE_REQUEST_UNCONFIRMED"));const storage=db();await processClaimedAgentTask(row({backend:"opencode",runtime_session_id:"ses_test",runtime_prompt_started_at:"started"}),storage as never);
 expect(storage.rpc).not.toHaveBeenCalled();expect(m.prompt).not.toHaveBeenCalled();
});
it("denies access before durable admission",async()=>{
 m.access.mockRejectedValue(new Error("AI access denied"));const storage=db();await expect(enqueueAgentTask("owner",{conversationId:id,prompt:"Research",clientTaskId:"stable"},storage as never)).rejects.toThrow("AI access denied");expect(storage.rpc).not.toHaveBeenCalled();
});

it("chooses execution on the server and omits it from the public task",async()=>{
 m.selectBackend.mockReturnValue("opencode");const storage=db();storage.rpc.mockResolvedValue({data:row({backend:"opencode"}),error:null});
 const task=await enqueueAgentTask("owner",{conversationId:id,prompt:"Research",clientTaskId:"stable"},storage as never);
 expect(storage.rpc).toHaveBeenCalledWith("om_enqueue_agent_task",expect.objectContaining({p_user_id:"owner",p_backend:"opencode"}));
 expect(task).not.toHaveProperty("backend");
});
it("reuses the stored executor on retries despite a changed server policy",async()=>{
 const storage=db();storage.from().maybeSingle.mockResolvedValue({data:{backend:"opencode"},error:null});storage.rpc.mockResolvedValue({data:row({backend:"opencode"}),error:null});
 await enqueueAgentTask("owner",{conversationId:id,prompt:"Research",clientTaskId:"stable"},storage as never);
 expect(m.selectBackend).not.toHaveBeenCalled();expect(storage.rpc).toHaveBeenCalledWith("om_enqueue_agent_task",expect.objectContaining({p_backend:"opencode"}));
 expect(storage.from().eq).toHaveBeenCalledWith("user_id","owner");
});
it("rejects browser attempts to choose an execution engine",()=>expect(()=>taskInput({conversationId:id,prompt:"Research",clientTaskId:"stable",backend:"opencode"})).toThrow("TASK_INVALID_INPUT"));
it("omits executor identity from saved task summaries",async()=>{
 const value=row({backend:"opencode"});const q:any={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,then:(resolve:any)=>Promise.resolve(resolve({data:[value],error:null}))};
 const tasks=await listAgentTasks("owner",{from:()=>q} as never);expect(tasks[0].id).toBe(id);expect(tasks[0]).not.toHaveProperty("backend");expect(tasks[0]).not.toHaveProperty("runtime_session_id");
});

it.each([
 ["ja", "バックグラウンドで実行中", "タスクの確認が必要です"],
 ["zh-CN", "正在后台运行", "此任务需要处理"],
])("localizes persisted progress and errors for %s", async (locale, progress, error) => {
 const value = row({ progress: "Running in background", error_code: "TASK_EXECUTION_FAILED" });
 const q = { select: () => q, eq: () => q, order: () => q, limit: () => Promise.resolve({ data: [value], error: null }) };
 const [task] = await listAgentTasks("owner", { from: () => q } as never, locale);
 expect(task.progress).toBe(progress);
 expect(task.error).toContain(error);
});

it("records task spend metrics on OpenCode completion and catch failure", async () => {
 m.poll.mockResolvedValueOnce({ state: "succeeded", text: JSON.stringify({ reply: "Result", citations: [], proposedMutations: [] }), usage: { input: 120, output: 30 } });
 const storage = db();
 await processClaimedAgentTask(
  row({ backend: "opencode", runtime_session_id: "ses_test", runtime_prompt_started_at: "2026-11-23T00:00:00Z", runtime_prompt_confirmed_at: "2026-11-23T00:00:01Z" }),
  storage as never
 );
 expect(m.recordSpend).toHaveBeenCalledWith(expect.objectContaining({
  userId: "owner",
  taskKind: "agent_background_task",
  taskId: id,
  backend: "opencode",
  status: "succeeded",
  inputTokens: 120,
  outputTokens: 30,
  totalTokens: 150
 }));

 m.recordSpend.mockClear();
 m.verify.mockRejectedValueOnce(new Error("REMOTE_TIMEOUT"));
 await processClaimedAgentTask(
  row({ backend: "opencode", runtime_session_id: "ses_test", runtime_prompt_started_at: "2026-11-23T00:00:00Z" }),
  storage as never
 );
 expect(m.recordSpend).toHaveBeenCalledWith(expect.objectContaining({
  userId: "owner",
  taskKind: "agent_background_task",
  taskId: id,
  backend: "opencode",
  status: "interrupted"
 }));
});
