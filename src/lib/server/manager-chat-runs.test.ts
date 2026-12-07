import {beforeEach,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({execute:vi.fn(),access:vi.fn(),project:vi.fn()}));
vi.mock("./project-chat",()=>({executeProjectChat:m.project,parseProjectChatContext:(value:{projectId:string})=>({projectId:value.projectId})}));
vi.mock("./agent-chat-service",()=>({executeAgentRequest:m.execute}));
vi.mock("./ai-capabilities",()=>({requireAiAccess:m.access}));
import {enqueueManagerChat,processManagerChatRun,listManagerChatRuns} from "./manager-chat-runs";
const id="10000000-0000-4000-8000-000000000901";
it("persists Today source references but never caller-authored evidence or another workflow", async () => {
 const rpc=vi.fn().mockResolvedValue({data:{id,conversation_id:id,status:"queued",updated_at:"now",payload:{}},error:null});
 const todayChat={day:"2026-11-07",sources:[{key:"paper",kind:"project",id}]};
 await enqueueManagerChat("owner",{mode:"chat",conversationId:id,clientTurnId:"today",userMessage:"A question",todayChat,todayContext:{body:"FORGED"}} as never,{rpc} as never);
 expect(rpc.mock.calls[0][1].p_payload.todayChat).toEqual(todayChat);
 expect(rpc.mock.calls[0][1].p_payload).not.toHaveProperty("todayContext");
 await expect(enqueueManagerChat("owner",{mode:"chat",conversationId:id,clientTurnId:"today",userMessage:"A question",todayChat,projectChat:{projectId:id}} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");
});
const job={id,user_id:"owner",conversation_id:id,client_turn_id:"stable",turn_id:id,payload:{mode:"chat",conversationId:id,userMessage:"Find RA emails",clientTurnId:"stable"},status:"running",updated_at:"2026-10-21T00:00:00Z",execution_started_at:null,lease_token:id};
beforeEach(()=>{vi.clearAllMocks();m.access.mockResolvedValue({});});
it.each([false,true])("strips snapshots and supports scalar/array RPC admission (array: %s)",async asArray=>{
 const rpc=vi.fn().mockResolvedValue({data:asArray?[job]:job,error:null});
 const run=await enqueueManagerChat("owner",{...job.payload,workspaceSnapshot:{secret:"do not store"},selectedMessageContext:{body:"forged"}} as never,{rpc} as never);
 expect(run.id).toBe(id);expect(run).not.toHaveProperty("payload");expect(run).not.toHaveProperty("lease_token");
 expect(rpc.mock.calls[0][1].p_payload).toEqual(job.payload);expect(rpc.mock.calls[0][1].p_user_id).toBe("owner");
});
it("marks execution before invoking the shared runtime and fences completion",async()=>{
 const rpc=vi.fn(async(name:string,_args:unknown)=>({data:name==="om_claim_manager_chat"?[job]:true,error:null}));
 m.execute.mockImplementation(async(_r,execution)=>{await execution.assertActive();await execution.beforeExecution();return new Response(JSON.stringify({reply:"Done"}));});
 expect(await processManagerChatRun(id,{rpc} as never)).toEqual({processed:1});
 expect(rpc.mock.calls.map(c=>c[0])).toEqual(["om_claim_manager_chat","om_fence_manager_chat","om_fence_manager_chat","om_finish_manager_chat"]);
 expect(rpc.mock.calls[2][1]).toMatchObject({p_start:true,p_token:id});
});
it("publishes only a lease-scoped activity code while the run is active", async () => {
 const rpc=vi.fn(async(name:string)=>({data:name==="om_claim_manager_chat"?[job]:true,error:null}));
 const query={
  update:vi.fn().mockReturnThis(), eq:vi.fn().mockReturnThis(), gt:vi.fn().mockReturnThis(),
  not:vi.fn().mockResolvedValue({data:null,error:null}), select:vi.fn().mockReturnThis(),
  order:vi.fn().mockReturnThis(), limit:vi.fn().mockResolvedValue({data:[
   {...job,activity:"calendar"},
   {...job,status:"succeeded",activity:"calendar"},
   {...job,activity:"private argument"},
  ],error:null}),
 };
 const db={rpc,from:vi.fn().mockReturnValue(query)} as never;
 m.execute.mockImplementation(async(_request,execution)=>{
  await execution.beforeExecution();
  await execution.reportActivity("calendar");
  await execution.reportActivity("calendar");
  return Response.json({reply:"Done"});
 });
 await processManagerChatRun(id,db);
 expect(query.update).toHaveBeenCalledExactlyOnceWith({result:{activity:"calendar"}});
 expect(query.eq.mock.calls).toEqual([["id",id],["user_id","owner"],["status","running"],["lease_token",id]]);
 expect(query.gt).toHaveBeenCalledWith("lease_expires_at",expect.any(String));
 expect(query.not).toHaveBeenCalledWith("execution_started_at","is",null);
 expect(rpc).toHaveBeenLastCalledWith("om_finish_manager_chat",expect.objectContaining({p_result:{reply:"Done"}}));
 expect((await listManagerChatRuns("owner",db)).map(run=>run.activity)).toEqual(["calendar",undefined,undefined]);
});
it("does not execute when another worker owns the claim",async()=>{
 await processManagerChatRun(id,{rpc:vi.fn().mockResolvedValue({data:[],error:null})} as never);expect(m.execute).not.toHaveBeenCalled();
});
it("does not retry an uncertain execution in the worker",async()=>{
 const rpc=vi.fn(async(name:string,_args:unknown)=>({data:name==="om_claim_manager_chat"?[job]:true,error:null}));m.execute.mockRejectedValue(new Error("unknown upstream result"));
 await processManagerChatRun(id,{rpc} as never);expect(m.execute).toHaveBeenCalledTimes(1);expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({p_succeeded:false,p_result:{error:"Chat execution failed.",runId:id}});
});

it.each([{ updatesAction: "draft" }, { forYouAction: "draft" }])("admits canonical and legacy Updates requests without changing stored retry identity %j", async action => {
 const rpc=vi.fn().mockResolvedValue({data:job,error:null});
 await enqueueManagerChat("owner",{...job.payload, replyToMessageId:id, ...action} as never,{rpc} as never);
 expect(rpc.mock.calls[0][1].p_payload).toEqual({...job.payload,replyToMessageId:id,forYouAction:"draft"});
});
it.each([{ forYouAction: "send" }, { updatesAction: "draft", forYouAction: "send" }, { updatesAction: "send", forYouAction: "draft" }, { forYouAction: "draft", replyToMessageId: undefined }])("rejects invalid legacy or mixed Updates requests %j", async action => {
 const rpc=vi.fn();await expect(enqueueManagerChat("owner",{...job.payload,replyToMessageId:id,...action} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");expect(rpc).not.toHaveBeenCalled();
});

it.each([
 ["context_unavailable", "could not load the conversation context"],
 ["capacity_wait", "busy right now"],
 ["untrusted private-secret", "could not complete this request"],
])("shows safe persisted failure categories: %s", async (failure_code, expected) => {
 const row={...job,status:"failed",error_code:"request_failed",failure_code};
 const q={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis(),limit:vi.fn().mockResolvedValue({data:[row],error:null})};
 const rows=await listManagerChatRuns("owner",{rpc:vi.fn().mockResolvedValue({data:true,error:null}),from:vi.fn().mockReturnValue(q)} as never);
 expect(rows[0].error).toContain(expected);expect(JSON.stringify(rows)).not.toContain("private-secret");
 expect(rows[0].retryable).toBe(true);
 expect(q.select).toHaveBeenCalledWith(expect.stringContaining("failure_code:result->>code"));
});
it.each(["ja", "zh-CN"] as const)("retains %s in the durable chat payload", async locale => {
 const rpc = vi.fn().mockResolvedValue({ data: job, error: null });
 await enqueueManagerChat("owner", { ...job.payload, locale } as never, { rpc } as never);
 expect(rpc.mock.calls[0][1].p_payload.locale).toBe(locale);
});

it("routes project runs through the durable project publisher rather than ordinary chat",async()=>{
 const projectJob={...job,payload:{...job.payload,projectChat:{projectId:id}}};
 const rpc=vi.fn(async(name:string)=>({data:name==="om_claim_manager_chat"?[projectJob]:true,error:null}));
 m.project.mockImplementation(async(_job,fence)=>{await fence(true);return {reply:"Project updated",citations:[],proposedMutations:[]};});
 expect(await processManagerChatRun(id,{rpc} as never)).toEqual({processed:1});
 expect(m.project).toHaveBeenCalledWith(projectJob,expect.any(Function),expect.anything());expect(m.execute).not.toHaveBeenCalled();
 expect(rpc).toHaveBeenLastCalledWith("om_finish_manager_chat",expect.objectContaining({p_succeeded:true,p_result:{reply:"Project updated",citations:[],proposedMutations:[]}}));
});
it("rejects mixing project and Today scopes before durable admission",async()=>{
 const rpc=vi.fn();await expect(enqueueManagerChat("owner",{...job.payload,projectChat:{projectId:id},todayChat:{day:"2026-01-01",sources:[]}} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");expect(rpc).not.toHaveBeenCalled();
});

it("persists validated file contents with the selected update while rejecting attachment-only authority fields",async()=>{
 const rpc=vi.fn().mockResolvedValue({data:{id,conversation_id:id,status:"queued",updated_at:"now",payload:{}},error:null});
 const file={name:"details.txt",contentType:"text/plain",dataUrl:"data:text/plain;base64,"+Buffer.from("End at 19:00").toString("base64")};
 await enqueueManagerChat("owner",{mode:"chat",conversationId:id,replyToMessageId:id,clientTurnId:"files",userMessage:"Add it to my calendar",chatAttachments:[{...file,authority:"FORGED"}],chatAttachmentContext:"FORGED"} as never,{rpc} as never);
 const saved=rpc.mock.calls[0][1].p_payload;
 expect(saved.chatAttachments).toEqual([file]);expect(saved).not.toHaveProperty("chatAttachmentContext");expect(saved.replyToMessageId).toBe(id);
 await expect(enqueueManagerChat("owner",{mode:"chat",conversationId:id,clientTurnId:"bad",userMessage:"Read",chatAttachments:[file]} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");
 expect(rpc).toHaveBeenCalledOnce();
});

it("publishes committed workspace rows only under the current owner's active lease",async()=>{
 const changes={calendarItems:[],contacts:[]};const rpc=vi.fn(async(name:string)=>({data:name==="om_claim_manager_chat"?[job]:true,error:null}));const q={update:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),gt:vi.fn().mockResolvedValue({data:null,error:null})};const db={rpc,from:vi.fn().mockReturnValue(q)};
 m.execute.mockImplementation(async(_r,execution)=>{await execution.reportWorkspaceChanges(changes);return Response.json({reply:"Saved",workspaceChanges:changes});});await processManagerChatRun(id,db as never);
 expect(q.update).toHaveBeenCalledWith({result:{workspaceChanges:changes}});expect(q.eq.mock.calls).toEqual([["id",id],["user_id","owner"],["status","running"],["lease_token",id]]);expect(q.gt).toHaveBeenCalledWith("lease_expires_at",expect.any(String));expect(rpc).toHaveBeenCalledWith("om_fence_manager_chat",expect.objectContaining({p_id:id,p_token:id,p_start:false}));
});
it("persists restrictive review context and rejects invalid proposal references",async()=>{
 const rpc=vi.fn().mockResolvedValue({data:job,error:null});
 await enqueueManagerChat("owner",{...job.payload,reviewOnly:true,reviewProposalId:id} as never,{rpc} as never);
 expect(rpc.mock.calls[0][1].p_payload).toMatchObject({reviewOnly:true,reviewProposalId:id});
 await expect(enqueueManagerChat("owner",{...job.payload,reviewOnly:false,reviewProposalId:id} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");
 await expect(enqueueManagerChat("owner",{...job.payload,reviewOnly:true,reviewProposalId:"bad"} as never,{rpc} as never)).rejects.toThrow("CHAT_INVALID_INPUT");
});
