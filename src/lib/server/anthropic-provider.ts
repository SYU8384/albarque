import { LlmCallFailure } from "./llm-routing";
import { classifyLlmFailure } from "../llm-admin";
import { parseToolArguments, type DirectConnection, type DirectModelResult, type ModelMessage, type ModelTool, type ModelToolCall } from "./direct-provider";

type Block = {type:string; [key:string]:unknown};
function contentBlocks(content:ModelMessage["content"]):Block[]{
 if(!content)return [];
 if(typeof content==="string")return [{type:"text",text:content}];
 return content.map(part=>{
  if(part.type==="text"&&typeof part.text==="string")return {type:"text",text:part.text};
  const image=part.image_url as {url?:unknown}|undefined;
  if(part.type==="image_url"&&typeof image?.url==="string"){
   const data=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.url);
   return {type:"image",source:data?{type:"base64",media_type:data[1],data:data[2]}:{type:"url",url:image.url}};
  }
  throw new Error("DIRECT_CONTENT_INVALID");
 });
}
function messages(input:ModelMessage[]) {
  const output:Array<{role:"user"|"assistant";content:Block[]}>=[];
  for(const message of input.filter(m=>m.role!=="system")){
    const role=message.role==="assistant"?"assistant":"user";
    const content:Block[]=message.role==="assistant"&&message.anthropicContent?message.anthropicContent as Block[]:message.role==="tool"
      ? [{type:"tool_result",tool_use_id:message.tool_call_id,content:message.content??""}]
      : [...contentBlocks(message.content),
         ...(message.tool_calls??[]).map(call=>({type:"tool_use",id:call.id,name:call.function.name,input:parseToolArguments(call.function.arguments)??{}}))];
    if(output.at(-1)?.role===role)output.at(-1)!.content.push(...content);
    else output.push({role,content});
  }
  return output;
}
/** Room for thinking, which newer Claude models do by default, as well as the answer. */
const CLAUDE_MAX_TOKENS = 16_384;
/** Opus 4.5, Sonnet 4.6, Haiku 5.5 and later, and every Fable and Mythos. Older models reject an effort. */
function takesEffort(model: string) {
  const match = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(model);
  if (!match) return false;
  const family = match[1].toLowerCase(), version = Number(match[2]) + Number(match[3] ?? 0) / 100;
  if (family === "fable" || family === "mythos") return true;
  return version >= (family === "opus" ? 4.05 : family === "sonnet" ? 4.06 : 5.05);
}
/** Native Messages transport. The caller retains account leases and retry ownership. */
export async function callAnthropicModel(input:{
 connection:DirectConnection;model:string;messages:ModelMessage[];tools?:ModelTool[];reasoningEffort?:"low"|"medium"|"high";signal:AbortSignal;
},fetcher:typeof fetch):Promise<DirectModelResult>{
 // A gateway may name the maker first, as in "anthropic/claude-x".
 const claude=/(^|\/)claude-/i.test(input.model);
 // Effort and caching go only to Anthropic itself: other servers of this format may refuse them.
 const firstParty=input.connection.baseUrl.startsWith("https://api.anthropic.com/");
 const response=await fetcher(input.connection.baseUrl+"/messages",{
  method:"POST",headers:{"content-type":"application/json","x-api-key":input.connection.apiKey,"anthropic-version":"2023-06-01",...(input.connection.authorization?{Authorization:input.connection.authorization}:{})},
  body:JSON.stringify({model:input.model,max_tokens:claude?Math.max(input.connection.maxTokens??0,CLAUDE_MAX_TOKENS):input.connection.maxTokens??8192,stream:true,
   // Current Claude models reject sampling parameters with a 400; other models in this format still take one.
   ...(claude?{}:{temperature:0.3}),
   ...(firstParty&&input.reasoningEffort&&takesEffort(input.model)?{output_config:{effort:input.reasoningEffort}}:{}),
   // A tool loop sends the same prefix again at every step, so cache it.
   ...(firstParty&&input.tools?.length?{cache_control:{type:"ephemeral"}}:{}),
   // Flash defaults to max effort; thinking shares the final JSON output budget.
   ...(/^MiniMax-M3\.1-Flash(?:-Preview)?$/i.test(input.model)?{output_config:{effort:"medium"}}:{}),
   ...(input.messages.some(m=>m.role==="system")?{system:input.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n")}:{ }),
   messages:messages(input.messages),
   ...(input.tools?.length?{tools:input.tools.map(t=>({name:t.function.name,description:t.function.description,input_schema:t.function.parameters})),tool_choice:{type:"auto"}}:{})}),
  signal:input.signal,cache:"no-store",redirect:"error",
 });
 if(!response.ok)throw new LlmCallFailure(classifyLlmFailure(response.status,undefined),response.status>=500,response.status<500);
 if(!response.body)throw new LlmCallFailure("unreachable",true);
 const result:DirectModelResult={text:"",toolCalls:[]};
 const calls=new Map<number,ModelToolCall>();
 const blocks=new Map<number,Block>();
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let pending="",bytes=0,completed=false,inputTokens:number|undefined,outputTokens:number|undefined;
 let inputUsage:Record<string,number>={};
 try{
  while(!completed){
   const part=await reader.read();if(part.done)break;
   bytes+=part.value.byteLength;if(bytes>4_000_000)throw new LlmCallFailure("invalid_output",true);
   pending+=decoder.decode(part.value,{stream:true});
   const lines=pending.split("\n");pending=lines.pop()!;
   for(const raw of lines){
    if(!raw.trim().startsWith("data:"))continue;
    const data=raw.trim().slice(5).trim();if(!data)continue;
    const chunk=JSON.parse(data);
    if(chunk.type==="error")throw new LlmCallFailure("unreachable",true);
    if(chunk.type==="message_start"){
     result.id=chunk.message?.id;
     const usage=chunk.message?.usage;inputUsage={...usage};
     const counts=[usage?.input_tokens,usage?.cache_read_input_tokens??0,usage?.cache_creation_input_tokens??0];
     inputTokens=counts.every(n=>Number.isInteger(n)&&n>=0)?counts.reduce((a,b)=>a+b,0):undefined;
     outputTokens=undefined;
    }
    if(chunk.type==="content_block_start"){
     if(!Number.isInteger(chunk.index)||chunk.index<0||chunk.index>100)throw new LlmCallFailure("invalid_output",true);
     blocks.set(chunk.index,{...chunk.content_block});
    }
    if(chunk.type==="content_block_start"&&chunk.content_block?.type==="tool_use"){
     if(!Number.isInteger(chunk.index)||chunk.index<0||chunk.index>15)throw new LlmCallFailure("invalid_output",true);
     calls.set(chunk.index,{id:chunk.content_block.id,type:"function",function:{name:chunk.content_block.name,arguments:""}});
    }
    if(chunk.type==="content_block_delta"){
     const block=blocks.get(chunk.index);
     if(chunk.delta?.type==="thinking_delta"&&block)block.thinking=String(block.thinking??"")+(chunk.delta.thinking??"");
     if(chunk.delta?.type==="signature_delta"&&block)block.signature=String(block.signature??"")+(chunk.delta.signature??"");
     if(chunk.delta?.type==="text_delta"&&block)block.text=String(block.text??"")+(chunk.delta.text??"");
     if(chunk.delta?.type==="text_delta")result.text+=chunk.delta.text??"";
     if(chunk.delta?.type==="input_json_delta"){
      const call=calls.get(chunk.index);if(!call)throw new LlmCallFailure("invalid_output",true);
      call.function.arguments+=chunk.delta.partial_json??"";
     }
    }
    if(chunk.type==="message_delta"){
     if(typeof chunk.delta?.stop_reason==="string")result.stopReason=chunk.delta.stop_reason;
     inputUsage={...inputUsage,...chunk.usage};
     const counts=[inputUsage.input_tokens,inputUsage.cache_read_input_tokens??0,inputUsage.cache_creation_input_tokens??0];
     inputTokens=counts.every(n=>Number.isInteger(n)&&n>=0)?counts.reduce((a,b)=>a+b,0):undefined;
     if(Number.isInteger(chunk.usage?.output_tokens)&&chunk.usage.output_tokens>=0)outputTokens=chunk.usage.output_tokens;
    }
    if(chunk.type==="message_stop"){completed=true;break;}
   }
  }
  if(!completed)throw new LlmCallFailure("unreachable",true);
  result.toolCalls=[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,call])=>({...call,function:{...call.function,arguments:call.function.arguments||"{}"}}));
  result.anthropicContent=[...blocks.entries()].sort((a,b)=>a[0]-b[0]).map(([index,block])=>block.type==="tool_use"?{...block,input:parseToolArguments(calls.get(index)?.function.arguments??"")??{}}:block);
  if(result.toolCalls.some(c=>!c.id||!c.function.name))throw new LlmCallFailure("invalid_output",true);
  if(Number.isInteger(inputTokens)&&Number.isInteger(outputTokens)){
   const cached=inputUsage.cache_read_input_tokens??0,written=inputUsage.cache_creation_input_tokens??0;
   result.usage={prompt_tokens:inputTokens,completion_tokens:outputTokens,total_tokens:inputTokens!+outputTokens!,...(cached||written?{prompt_tokens_details:{cached_tokens:cached,cache_write_tokens:written}}:{})};
  }
  return result;
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
