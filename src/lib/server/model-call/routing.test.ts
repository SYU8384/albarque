import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LlmSnapshot } from "@/lib/llm-admin";
import type { LlmSelection } from "@/lib/llm-routing";
const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  rpc: vi.fn(),
  writes: [] as Array<{ table: string; action: string; value: unknown }>,
}));
vi.mock("../llm-admin-store", () => ({ getLlmSnapshot: mocks.snapshot }));
vi.mock("../supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      const q = {
        update(value: unknown) {
          mocks.writes.push({ table, action: "update", value });
          return q;
        },
        insert(value: unknown) {
          mocks.writes.push({ table, action: "insert", value });
          return q;
        },
        delete() {
          mocks.writes.push({ table, action: "delete", value: null });
          return q;
        },
        eq() {
          return q;
        },
        then(resolve: (r: { data: null; error: null }) => unknown) {
          return Promise.resolve(resolve({ data: null, error: null }));
        },
      };
      return q;
    },
  }),
}));
import { callModel, LlmCallFailure, type ModelCallRequest, type ModelVerdict } from "./index";
import { chatStream } from "./testing";

/*
 * Routing, through the module's interface. Each test's `invoke` stands in for
 * one conversation with the chosen connection: it returns the caller's verdict
 * (with the tokens that conversation used) or throws a provider failure.
 */
type Attempt<T> = ModelVerdict<T> & { inputTokens?: number; outputTokens?: number };
function runWithLlmRouting<T>({ invoke, ...options }: Omit<ModelCallRequest<T>, "converse" | "read" | "messages"> & { invoke: (selection: LlmSelection) => Promise<Attempt<T>> }) {
  return callModel<T>({ ...options, converse: async session => {
    const attempt = await invoke(session.selection);
    if (attempt?.inputTokens !== undefined) session.record({ freshInputTokens: attempt.inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: attempt.outputTokens ?? 0, reasoningTokens: 0 });
    return attempt;
  } } as ModelCallRequest<T>);
}
const directConnections = JSON.stringify({ first: { baseUrl: "https://first.test/v1", apiKey: "k1" }, second: { baseUrl: "https://second.test/v1", apiKey: "k2" } });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function snapshot(): LlmSnapshot {
  const stamp = new Date().toISOString();
  return {
    connections: ["first", "second"].map((id) => ({
      id,
      name: id,
      provider: "openai",
      account_scope: "shared",
      enabled: true,
      runtime_ref: id,
      desired_version: 1,
      applied_version: 1,
      health: "working",
      checked_at: stamp,
      last_success_at: stamp,
      error_code: null,
      max_concurrency: 1,
    })),
    models: ["first", "second"].map((id) => ({
      id,
      connection_id: id,
      model_key: "gpt-6-luna",
      name: id,
      capabilities: ["json"],
      verified_at: stamp,
      verified_version: 1,
      enabled: true,
    })),
    routes: [{ workflow: "chat", model_ids: ["first", "second"], version: 4 }],
    activity: [],
    operations: [],
    blockedJobs: 0,
  };
}
beforeEach(() => {
  mocks.snapshot.mockReset().mockResolvedValue(snapshot());
  mocks.rpc.mockReset().mockResolvedValue({ data: "lease", error: null });
  mocks.writes.length = 0;
});
it.each([{safe:true,attempts:1,allowed:true},{safe:false,attempts:1,allowed:false},{safe:true,attempts:2,allowed:false}])("bounds stale verified recovery to one safe inference: %j",async({safe,attempts,allowed})=>{
 const s=snapshot();s.connections.forEach(c=>{c.checked_at=new Date(Date.now()-900001).toISOString();});mocks.snapshot.mockResolvedValue(s);
 const invoke=vi.fn(async()=>({value:"recovered",valid:true}));
 const result=runWithLlmRouting({workflow:"chat",capabilities:["json"],safeToRetry:safe,maxInferenceAttempts:attempts,allowVerifiedRecoveryProbe:true,invoke});
 if(allowed){await expect(result).resolves.toMatchObject({value:"recovered"});expect(invoke).toHaveBeenCalledTimes(1);}else{await expect(result).rejects.toThrow("no_compatible_model");expect(invoke).not.toHaveBeenCalled();}
});
it("records the connection actually used after a configured safe alternative", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new LlmCallFailure("authentication_failed"))
    .mockResolvedValueOnce({ value: "ok", valid: true, inputTokens: 12 });
  const result = await runWithLlmRouting({
    workflow: "chat",
    safeToRetry: true,
    capabilities: ["json"],
    invoke,
  });
  expect(result.selection.connection.id).toBe("second");
  expect(
    mocks.writes.filter((w) => w.table === "llm_request_activity").map((w) => w.value),
  ).toEqual([
    expect.objectContaining({ connection_id: "first", outcome: "authentication_failed" }),
    expect.objectContaining({
      connection_id: "second",
      outcome: "success",
      input_tokens: 12,
      route_version: 4,
    }),
  ]);
});
it("does not replay uncertain tool outcomes and retains the capacity lease", async () => {
  const invoke = vi.fn().mockRejectedValue(new Error("private-secret-from-provider"));
  await expect(
    runWithLlmRouting({ workflow: "chat", safeToRetry: false, capabilities: ["json"], invoke }),
  ).rejects.toThrow("LLM_UNCERTAIN");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(mocks.writes.some((w) => w.action === "delete")).toBe(false);
  expect(JSON.stringify(mocks.writes)).not.toContain("private-secret");
});
it("never invokes a model when shared capacity is exhausted", async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  const invoke = vi.fn();
  await expect(
    runWithLlmRouting({ workflow: "chat", safeToRetry: true, capabilities: ["json"], invoke }),
  ).rejects.toThrow("account_concurrency_limit");
  expect(invoke).not.toHaveBeenCalled();
});
it("treats invalid structured output as failure and uses only an explicit safe alternative", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ value: {}, valid: false })
    .mockResolvedValueOnce({ value: "valid", valid: true });
  expect(
    (
      await runWithLlmRouting({
        workflow: "chat",
        safeToRetry: true,
        capabilities: ["json"],
        invoke,
      })
    ).value,
  ).toBe("valid");
  expect(mocks.writes).toContainEqual(
    expect.objectContaining({
      table: "llm_request_activity",
      value: expect.objectContaining({ outcome: "invalid_output" }),
    }),
  );
});
it("does not fall back to a provider outside the configured route", async () => {
  const s = snapshot();
  s.routes[0].model_ids = ["first"];
  mocks.snapshot.mockResolvedValue(s);
  const invoke = vi.fn().mockRejectedValue(new LlmCallFailure("rate_limited"));
  await expect(
    runWithLlmRouting({ workflow: "chat", safeToRetry: true, capabilities: ["json"], invoke }),
  ).rejects.toThrow("rate_limited");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("uses an explicit alternative after a confirmed pre-inference failure even for tool workflows", async () => {
  const invoke = vi.fn()
    .mockRejectedValueOnce(new LlmCallFailure("authentication_failed", false))
    .mockResolvedValueOnce({ value: "ok", valid: true });
  const result = await runWithLlmRouting({workflow: "chat", safeToRetry: false, capabilities: ["json"], invoke});
  expect(result.selection.connection.id).toBe("second");
  expect(invoke).toHaveBeenCalledTimes(2);
});
it("retains usage from invalid model output", async () => {
 const invoke=vi.fn().mockResolvedValueOnce({value:{},valid:false,inputTokens:123,outputTokens:45}).mockResolvedValueOnce({value:"ok",valid:true});
 await runWithLlmRouting({workflow:"chat",safeToRetry:true,capabilities:["json"],invoke});
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_request_activity",value:expect.objectContaining({outcome:"invalid_output",input_tokens:123,output_tokens:45})}));
});
it("does not invoke a provider or change its health when the durable context budget refuses a call", async () => {
 const invoke=vi.fn();
 await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,capabilities:["json"],beforeInference:async()=>{throw new Error("EMAIL_WORK_ATTEMPTS_EXHAUSTED");},invoke})).rejects.toThrow("EMAIL_WORK_ATTEMPTS_EXHAUSTED");
 expect(invoke).not.toHaveBeenCalled();
 expect(mocks.writes.some(w=>w.table==="llm_connections")).toBe(false);
});
it("blocks legacy providers even when healthy and explicitly routed", async () => {
 const s=snapshot();s.connections[0].provider="minimax-portal";s.connections[1].provider="deepseek";s.connections[1].health="insufficient_balance";s.connections[1].checked_at="2020-01-01T00:00:00Z";
 mocks.snapshot.mockResolvedValue(s);
 const invoke=vi.fn().mockResolvedValue({value:"ok",valid:true});
 await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,capabilities:["json"],invoke})).rejects.toThrow("no_compatible_model");
 expect(invoke).not.toHaveBeenCalled();
});
it("distinguishes invalid assessments from malformed model output without losing usage", async()=>{
 const invoke=vi.fn().mockResolvedValueOnce({value:{},valid:false,validationFailure:"assessment_validation_failed" as const,inputTokens:80,outputTokens:20}).mockResolvedValueOnce({value:"ok",valid:true});
 await runWithLlmRouting({workflow:"chat",safeToRetry:true,capabilities:["json"],invoke});
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_request_activity",value:expect.objectContaining({outcome:"assessment_validation_failed",input_tokens:80,output_tokens:20})}));
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_connections",value:expect.objectContaining({health:"degraded"})}));
});
// Exercise the real routing -> queue classification seam: a paid invalid
// response must consume the queue attempt, rather than be deferred/refunded.
it("bounds paid invalid-output retries across repeated queue drains", async () => {
  const { processJobQueue } = await import("../job-queue");
  const s = snapshot();
  s.routes[0].model_ids = ["first"];
  mocks.snapshot.mockResolvedValue(s);
  const invoke = vi.fn().mockResolvedValue({ value: {}, valid: false });
  let attempts = 0;
  let terminal = false;
  const adapter = {
    name: "invalid-output-regression",
    claim: async () => terminal ? [] : [{ id: "same-email", attempts: ++attempts }],
    process: async () => { await runWithLlmRouting({ workflow: "chat", safeToRetry: true, capabilities: ["json"], invoke }); },
    complete: async () => {},
    onJobError: () => {},
    fail: async (_job: { id: string }, error: { kind: string }) => {
      if (error.kind === "llm-blocked") attempts -= 1;
      else if (attempts >= 3) terminal = true;
    },
  };
  for (let drain = 0; drain < 8; drain++) await processJobQueue(adapter, 1);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(terminal).toBe(true);
});

it("bounds a requested draft to one inference even with configured alternatives",async()=>{
 const invoke=vi.fn().mockRejectedValue(new LlmCallFailure("invalid_output"));
 await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,maxInferenceAttempts:1,capabilities:["json"],invoke})).rejects.toThrow("invalid_output");
 expect(invoke).toHaveBeenCalledTimes(1);
});

it.each(["paused","exhausted","busy","uncertain","blocked"])("does not invoke inference when durable accounting returns %s", async status => {
 mocks.rpc.mockImplementation(async (name:string) => name==="om_prepare_automatic_inference"?{data:{status},error:null}:{data:"lease",error:null});
 const invoke=vi.fn();
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],userId:"u",automaticInference:{source:"email_summary",key:"unchanged"},safeToRetry:true,invoke})).rejects.toThrow("automatic_"+status);
 expect(invoke).not.toHaveBeenCalled();
});
it("reuses the completed response without claiming a provider lease or logging inference",async()=>{
 mocks.rpc.mockResolvedValue({data:{status:"cached",response:{value:"saved",selection:{modelRef:"cached"}}},error:null});
 const invoke=vi.fn();
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],userId:"u",automaticInference:{source:"email_summary",key:"same"},safeToRetry:true,invoke})).resolves.toMatchObject({value:"saved",reused:true});
 expect(invoke).not.toHaveBeenCalled();
 expect(mocks.rpc).toHaveBeenCalledTimes(1);
 expect(mocks.writes).toHaveLength(0);
});
it("charges and settles every fallback, preserving failed-call usage and request identity",async()=>{
 let prepares=0;
 mocks.rpc.mockImplementation(async(name:string,args:Record<string,unknown>)=>{
  if(name==="om_prepare_automatic_inference")return {data:{status:++prepares===1?"ready":"reserved"},error:null};
  if(name==="om_finish_automatic_inference")return {data:true,error:null};
  return {data:"lease",error:null};
 });
 const invoke=vi.fn().mockResolvedValueOnce({value:"bad",valid:false,inputTokens:100,outputTokens:20,requestId:"req-failed",usage:{raw:{prompt_tokens:100}}}).mockResolvedValueOnce({value:"ok",valid:true,inputTokens:110,outputTokens:10,requestId:"req-ok"});
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],userId:"u",automaticInference:{source:"email_summary",key:"same"},safeToRetry:true,invoke})).resolves.toMatchObject({value:"ok"});
 expect(mocks.rpc.mock.calls.filter(c=>c[0]==="om_finish_automatic_inference").map(c=>c[1].p_outcome)).toEqual(["failure","success"]);
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_request_activity",value:expect.objectContaining({outcome:"invalid_output",input_tokens:100,runtime_request_id:"req-failed"})}));
});
it("refunds only a refused pre-inference callback and leaves provider health unchanged",async()=>{
 mocks.rpc.mockImplementation(async(name:string,args:Record<string,unknown>)=>({data:name==="om_prepare_automatic_inference"?{status:args.p_reserve?"reserved":"ready"}:name==="om_finish_automatic_inference"?true:"lease",error:null}));
 const invoke=vi.fn();
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],userId:"u",automaticInference:{source:"email_work",key:"same"},safeToRetry:true,beforeInference:async()=>{throw new Error("SOURCE_CHANGED");},invoke})).rejects.toThrow("SOURCE_CHANGED");
 expect(invoke).not.toHaveBeenCalled();
 expect(mocks.rpc).toHaveBeenCalledWith("om_finish_automatic_inference",expect.objectContaining({p_outcome:"not_started"}));
 expect(mocks.writes.some(w=>w.table==="llm_connections")).toBe(false);
});
it("stops fallback when durable settlement fails",async()=>{
 mocks.rpc.mockImplementation(async(name:string,args:Record<string,unknown>)=>({data:name==="om_prepare_automatic_inference"?{status:args.p_reserve?"reserved":"ready"}:name==="om_finish_automatic_inference"?false:"lease",error:null}));
 const invoke=vi.fn().mockResolvedValue({value:"bad",valid:false});
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],userId:"u",automaticInference:{source:"email_work",key:"same"},safeToRetry:true,invoke})).rejects.toThrow("automatic_settlement_unconfirmed");
 expect(invoke).toHaveBeenCalledTimes(1);
});
it("preserves the rejected response for failed-call application telemetry",async()=>{
 const lastValue={reply:"bad",runtimeMetadata:{usage:{inputTokens:44,outputTokens:5,raw:{}}}};
 const invoke=vi.fn().mockResolvedValue({value:lastValue,valid:false,inputTokens:44,outputTokens:5});
 await expect(runWithLlmRouting({workflow:"chat",capabilities:["json"],safeToRetry:true,maxInferenceAttempts:1,invoke})).rejects.toMatchObject({lastValue});
});

it("does not damage provider health or try a second account on local capacity wait",async()=>{const invoke=vi.fn().mockRejectedValue(new LlmCallFailure("capacity_wait",false,true));await expect(runWithLlmRouting({workflow:"chat",safeToRetry:false,capabilities:["json"],invoke})).rejects.toThrow("LLM_BLOCKED: capacity_wait");expect(invoke).toHaveBeenCalledTimes(1);expect(mocks.writes.some(w=>w.table==="llm_connections")).toBe(false);});

it("does not mark the provider unhealthy for a request that cannot fit the budget",async()=>{const invoke=vi.fn().mockRejectedValue(new LlmCallFailure("capacity_request_too_large",false,true));await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,capabilities:["json"],invoke})).rejects.toThrow("capacity_request_too_large");expect(invoke).toHaveBeenCalledTimes(1);expect(mocks.writes.some(w=>w.table==="llm_connections")).toBe(false);});

it("records metered paid usage even when a later tool-loop inference fails", async () => {
  vi.stubEnv("ALBARQUE_RUNTIME_URL", ""); vi.stubEnv("ALBARQUE_RUNTIME_TOKEN", ""); vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS", directConnections);
  const fetcher = vi.fn()
    .mockResolvedValueOnce(chatStream({ toolCalls: [{ id: "t1", name: "search", arguments: "{}" }] }, { usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } } }))
    .mockRejectedValueOnce(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", fetcher);
  await expect(callModel({ workflow: "chat", userId: "owner", capabilities: ["json"], safeToRetry: false, converse: async session => {
    await session.send({ messages: [{ role: "user", content: "Find" }] });
    await session.send({ messages: [{ role: "user", content: "Find" }] });
    return { value: "never", valid: true };
  } })).rejects.toThrow("LLM_UNCERTAIN: unreachable");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(mocks.writes.find(write => write.table === "llm_request_activity")?.value).toMatchObject({ user_id: "owner", outcome: "unreachable", input_tokens: 1000, output_tokens: 100, cost_source: "unpriced", cost_nano_usd: null, usage_details: { priced_calls: 1, unpriced_calls: 1 } });
});
it("uses a configured alternative after an uncertain read-only transport failure while retaining the failed attempt",async()=>{
 const invoke=vi.fn().mockRejectedValueOnce(new LlmCallFailure("unreachable",true)).mockResolvedValueOnce({value:"recovered",valid:true});
 const result=await runWithLlmRouting({workflow:"chat",safeToRetry:true,maxInferenceAttempts:2,capabilities:["json"],invoke});
 expect(result.value).toBe("recovered");expect(invoke).toHaveBeenCalledTimes(2);
 expect(mocks.writes.filter(w=>w.table==="llm_request_activity").map(w=>(w.value as any).outcome)).toEqual(["unreachable","success"]);
 expect(mocks.writes.filter(w=>w.table==="llm_execution_leases"&&w.action==="delete")).toHaveLength(1);
});
it("records diagnostic stage and status while preserving unknown usage",async()=>{
 const failure=new LlmCallFailure("unreachable",true);Object.assign(failure,{diagnostic:{stage:"provider_http",httpStatus:503,requestId:"req-503"}});
 await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,maxInferenceAttempts:1,capabilities:["json"],invoke:vi.fn().mockRejectedValue(failure)})).rejects.toThrow("unreachable");
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_request_activity",value:expect.objectContaining({input_tokens:null,output_tokens:null,usage_details:{failure:{stage:"provider_http",httpStatus:503,requestId:"req-503"}},runtime_request_id:"req-503"})}));
});
it("does not damage provider health when the protected connection resolver is unavailable",async()=>{
 const failure=new LlmCallFailure("unreachable",false,true);failure.diagnostic={stage:"connection_resolution",httpStatus:503};
 await expect(runWithLlmRouting({workflow:"chat",safeToRetry:true,maxInferenceAttempts:1,capabilities:["json"],invoke:vi.fn().mockRejectedValue(failure)})).rejects.toThrow("connection_resolution_unavailable");
 expect(mocks.writes.some(w=>w.table==="llm_connections"&&w.action==="update")).toBe(false);
 expect(mocks.writes).toContainEqual(expect.objectContaining({table:"llm_request_activity",value:expect.objectContaining({usage_details:{failure:{stage:"connection_resolution",httpStatus:503}}})}));
});
it("checks again for foreground capacity before attempting inference", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: null, error: null });
  const invoke = vi.fn(async () => ({ value: "ok", valid: true }));
  await expect(runWithLlmRouting({
    workflow: "chat", safeToRetry: false, capabilities: ["json"],
    capacityWaitSignal: new AbortController().signal, invoke,
  })).resolves.toMatchObject({ value: "ok" });
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("records task attribution, usage_ledger_ids, and step rollup metrics without altering cached replays", async () => {
  vi.stubEnv("ALBARQUE_RUNTIME_URL", ""); vi.stubEnv("ALBARQUE_RUNTIME_TOKEN", ""); vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS", directConnections);
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => chatStream({ text: "{}" }, {
    usage: { prompt_tokens: 200, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 15 } },
  }, { headers: { "x-albarque-usage-id": "11111111-1111-4111-8111-111111111111" } }));
  vi.stubGlobal("fetch", fetcher);
  await callModel({
    workflow: "chat",
    userId: "user-1",
    safeToRetry: false,
    capabilities: ["json"],
    taskAttribution: {
      taskKind: "email_work_extraction",
      taskId: "job-77",
      linkedWorkspaceTaskId: "22222222-2222-4222-8222-222222222222"
    },
    messages: [{ role: "user", content: "Extract" }],
    read: () => ({ value: "ok", valid: true }),
  });
  expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ "x-albarque-owner": "user-1", "x-albarque-task": "email_work_extraction:job-77" });
  expect(mocks.writes).toContainEqual(
    expect.objectContaining({
      table: "llm_request_activity",
      action: "insert",
      value: expect.objectContaining({
        context_ids: expect.objectContaining({
          taskKind: "email_work_extraction",
          taskId: "job-77",
          taskHash: expect.stringMatching(/^[a-f0-9]{64}$/)
        }),
        usage_details: expect.objectContaining({
          usage_ledger_ids: ["11111111-1111-4111-8111-111111111111"]
        })
      })
    })
  );
  expect(mocks.rpc).toHaveBeenCalledWith(
    "om_record_task_spend_step",
    expect.objectContaining({
      p_user_id: "user-1",
      p_task_kind: "email_work_extraction",
      p_task_id: "job-77",
      p_status: "succeeded",
      p_input_tokens: 200,
      p_output_tokens: 50,
      p_cached_input_tokens: 40,
      p_reasoning_tokens: 15,
      p_nano_usd: expect.any(Number),
      p_usage_ledger_ids: ["11111111-1111-4111-8111-111111111111"],
      p_linked_workspace_task_id: "22222222-2222-4222-8222-222222222222"
    })
  );

  mocks.rpc.mockReset().mockResolvedValue({ data: { status: "cached", response: { value: "saved", selection: { modelRef: "cached" } } }, error: null });
  mocks.writes.length = 0;
  const cachedInvoke = vi.fn();
  await expect(
    runWithLlmRouting({
      workflow: "chat",
      userId: "user-1",
      capabilities: ["json"],
      automaticInference: { source: "email_summary", key: "cached-key" },
      safeToRetry: true,
      invoke: cachedInvoke
    })
  ).resolves.toMatchObject({ value: "saved", reused: true });
  expect(cachedInvoke).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalledWith("om_record_task_spend_step", expect.anything());
});

it.each(["invalid", "outage", "config"] as const)("settles triage %s with its own accounting outcome", async kind => {
  const state = snapshot();
  state.routes[0].workflow = "triage_email_event";
  state.models[0].capabilities.push("tools");
  mocks.snapshot.mockResolvedValue(state);
  mocks.rpc.mockImplementation(async (name, args) => ({data: name === "om_prepare_triage_inference" ?
    {status: args.p_reserve ? "reserved" : "ready"} : true, error:null}));
  await expect(runWithLlmRouting({workflow:"triage_email_event", userId:"owner", preferredModel:"first",
    safeToRetry:true, automaticInference:{source:"email_triage",key:"message"}, usageContext:{messageId:"message"},
    invoke: async () => {
      if (kind === "invalid") return {valid:false,value:null,rejectionCode:"missing_email_triage"};
      const error = new LlmCallFailure(kind === "config" ? "authentication_failed" : "unreachable", kind === "outage",kind === "config");
      error.diagnostic = {stage:"provider_http",httpStatus:kind === "outage" ? 503 : 401};
      throw error;
    }
  })).rejects.toThrow("LLM_BLOCKED");
  expect(mocks.rpc).toHaveBeenCalledWith("om_finish_triage_inference",expect.objectContaining({
    p_outcome: kind === "invalid" ? "rejected" : kind === "outage" ? "route_outage" : "not_started"
  }));
  if (kind === "invalid") expect(mocks.writes).toContainEqual(expect.objectContaining({
    table:"llm_request_activity",value:expect.objectContaining({usage_details:{failure:{stage:"provider_response",rejectionCode:"missing_email_triage"}}})
  }));
});
