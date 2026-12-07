import { LlmCallFailure } from "./llm-routing";
import { diagnosedFailure, diagnosticFetch, httpFailure } from "./llm-failure-diagnostics";
import { retryingFetch } from "./provider-retry";
export type ModelJsonSchema = { name: string; schema: Record<string, unknown> };
export type DirectConnection = { baseUrl: string; apiKey: string; protocol?: "openai" | "anthropic" | "openai-responses"; maxTokens?: number; authorization?: string };
export type ModelMessage = {role: "system" | "user" | "assistant" | "tool"; content: string | Array<Record<string,unknown>> | null; tool_calls?: ModelToolCall[]; tool_call_id?: string; reasoning_content?: string; responsesContent?: Array<Record<string,unknown>>; anthropicContent?: Array<Record<string,unknown>>};
export type ModelToolCall = {id: string; type: "function"; function: {name: string; arguments: string}};
export type ModelTool = {type: "function"; function: {name: string; description: string; parameters: Record<string, unknown>}};
export type DirectModelResult = {text: string; toolCalls: ModelToolCall[]; stopReason?:string; usage?: {prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_tokens_details?: Record<string, unknown>; completion_tokens_details?: Record<string, unknown>}; id?: string; usageId?: string; reasoningContent?: string; responsesContent?: Array<Record<string,unknown>>; anthropicContent?: Array<Record<string,unknown>>};
/** Arguments as an object, or undefined when the model sent something else. */
export function parseToolArguments(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}
/** A call to send back as history: providers reject arguments that aren't a JSON object. */
export function replayableToolCall(call: ModelToolCall): ModelToolCall {
  return parseToolArguments(call.function.arguments) ? call : { ...call, function: { ...call.function, arguments: "{}" } };
}
export function readUsageId(response: Response): string | undefined {
  const value = response.headers?.get?.("x-albarque-usage-id")?.trim();
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
}
export function directConnection(runtimeRef: string, env: {ALBARQUE_DIRECT_CONNECTIONS?: string} = process.env as {ALBARQUE_DIRECT_CONNECTIONS?: string}): DirectConnection {
  let settings: unknown;
  try { settings = JSON.parse(env.ALBARQUE_DIRECT_CONNECTIONS ?? "{}"); } catch { throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID"); }
  const value = (settings as Record<string, DirectConnection> | null)?.[runtimeRef];
  if (!value || typeof value.apiKey !== "string" || !value.apiKey.trim() || typeof value.baseUrl !== "string") throw new Error("DIRECT_CONNECTION_SETUP_REQUIRED");
  const url = new URL(value.baseUrl);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
  if(value.protocol !== undefined && value.protocol !== "openai" && value.protocol !== "anthropic" && value.protocol !== "openai-responses") throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
  return {...value,baseUrl: url.toString().replace(/\/$/, ""), apiKey: value.apiKey};
}
/** A streaming provider connection; caller owns the original deadline and the tool loop. */
export async function callDirectModel(input: {
  connection: DirectConnection; model: string; capacityOwner?:string; capacityPriority?:"foreground"|"background"; taskHeader?: string; reasoningEffort?: "low" | "medium" | "high"; messages: ModelMessage[]; tools?: ModelTool[]; jsonSchema?: ModelJsonSchema; signal: AbortSignal;
}, fetcher: typeof fetch = fetch): Promise<DirectModelResult> {
  // The hosted broker owns its own retries.
  if(process.env.ALBARQUE_DESKTOP === "1") fetcher = retryingFetch(fetcher);
  if(input.connection.protocol === "openai-responses") { const {callResponsesModel} = await import("./responses-provider"); return callResponsesModel(input,fetcher); }
  if(input.connection.protocol === "anthropic") { const {callAnthropicModel} = await import("./anthropic-provider"); return callAnthropicModel(input,fetcher); }
  const response = await diagnosticFetch(fetcher, input.connection.baseUrl + "/chat/completions", {
    method: "POST", headers: {"content-type":"application/json", Authorization: "Bearer " + input.connection.apiKey, ...(input.capacityOwner?{"x-albarque-owner":input.capacityOwner}:{}), ...(input.taskHeader?{"x-albarque-task":input.taskHeader}:{}), "x-albarque-priority":input.capacityPriority??"background"},
    body: JSON.stringify({model: input.model, messages: input.messages, store: false, stream: true, stream_options: {include_usage:true}, temperature:0.3,
      ...(input.connection.maxTokens?{max_tokens:input.connection.maxTokens}:{}),
      ...(input.tools?.length ? {tools:input.tools, tool_choice:"auto"} : {response_format:input.jsonSchema?{type:"json_schema",json_schema:{...input.jsonSchema,strict:true}}:{type:"json_object"}})}),
    signal: input.signal, cache:"no-store",redirect:"error",
  });
  const usageId = readUsageId(response);
  if (!response.ok) {
    const failure = httpFailure(response, "provider_http");
    if (usageId) failure.usageLedgerIds = [usageId];
    throw failure;
  }
  if (!response.body) {
    const failure = new LlmCallFailure("unreachable", true);
    if (usageId) failure.usageLedgerIds = [usageId];
    throw failure;
  }
  const result: DirectModelResult = {text:"",toolCalls:[],...(usageId?{usageId}:{})};
  const calls = new Map<number, ModelToolCall>();
  const reader = response.body.getReader(); const decoder = new TextDecoder();
  let pending="", bytes=0, completed=false, finished=false;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 4_000_000) throw new LlmCallFailure("invalid_output", true);
      pending += decoder.decode(part.value,{stream:true});
      const lines = pending.split("\n"); pending=lines.pop()!;
      for (const raw of lines) {
        const line=raw.trim(); if (!line.startsWith("data:")) continue;
        const data=line.slice(5).trim();
        if (data==="[DONE]") {completed=true; break;}
        if (!data) continue;
        const chunk=JSON.parse(data);
        if (chunk.error) throw new LlmCallFailure("unreachable", true);
        if (typeof chunk.id==="string") result.id=chunk.id;
        if (chunk.usage) result.usage=chunk.usage;
        for (const choice of chunk.choices ?? []) {
          if (choice.index !== undefined && choice.index !== 0) continue;
          if (choice.finish_reason) {finished=true;result.stopReason=choice.finish_reason;}
          const delta=choice.delta ?? {};
          if (typeof delta.content==="string") result.text+=delta.content;
          if (typeof delta.reasoning_content==="string") result.reasoningContent=(result.reasoningContent??"")+delta.reasoning_content;
          for (const call of delta.tool_calls ?? []) {
            if (!Number.isInteger(call.index) || call.index<0 || call.index>15) throw new LlmCallFailure("invalid_output",true);
            const current=calls.get(call.index) ?? {id:"",type:"function",function:{name:"",arguments:""}};
            if (call.id) current.id=call.id;
            if (call.function?.name) current.function.name+=call.function.name;
            if (call.function?.arguments) current.function.arguments+=call.function.arguments;
            calls.set(call.index,current);
          }
        }
      }
      if(completed)break;
    }
    if (!completed || !finished) throw new LlmCallFailure("unreachable",true);
    result.toolCalls=[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,call])=>call);
    if (result.toolCalls.some(c=>!c.id || !c.function.name)) throw new LlmCallFailure("invalid_output",true);
    return result;
  } catch (error) {
    const failure = diagnosedFailure(error, "provider_stream");
    if (usageId && !failure.usageLedgerIds?.length) failure.usageLedgerIds = [usageId];
    throw failure;
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

/** Resolve exact registry revisions through the product credential transport. */
export async function resolveDirectConnection(runtimeRef:string,version:number,model:string,env:Record<string,string|undefined>=process.env):Promise<DirectConnection>{
 const base=env.ALBARQUE_RUNTIME_URL?.trim().replace(/\/$/,""),token=env.ALBARQUE_RUNTIME_TOKEN?.trim();
 if(!base&&!token)return directConnection(runtimeRef,env);
 if(!base||!token)throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
 const url=new URL(base);
 if((url.protocol!=="https:"&&!(url.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(url.hostname)))||url.username||url.password||url.search||url.hash)throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
 if(!Number.isInteger(version)||version<1||!/^[a-zA-Z0-9-]+$/.test(runtimeRef))throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
 const response=await diagnosticFetch(fetch,base+"/api/connections/resolve",{method:"POST",headers:{Authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({runtimeRef,version,model,responses:true}),signal:AbortSignal.timeout(10000),cache:"no-store",redirect:"error"},"connection_resolution");
 if(!response.ok)throw httpFailure(response,"connection_resolution");
 const result=await response.json();
 if(result.version!==version||!["anthropic","openai","openai-responses"].includes(result.protocol))throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
 return {baseUrl:base+"/connections/"+runtimeRef+"/v"+version,apiKey:token,authorization:"Bearer "+token,protocol:result.protocol};
}
