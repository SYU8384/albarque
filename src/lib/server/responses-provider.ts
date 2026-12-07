import { readUsageId, type DirectConnection, type DirectModelResult, type ModelMessage, type ModelTool, type ModelJsonSchema } from "./direct-provider";
import {LlmCallFailure} from "./llm-routing";
import {diagnosedFailure,diagnosticFetch,httpFailure} from "./llm-failure-diagnostics";

/** Stateless Responses turns retain encrypted reasoning only inside the server tool loop. */
export async function callResponsesModel(input: {connection:DirectConnection; model:string; messages:ModelMessage[]; tools?:ModelTool[]; jsonSchema?:ModelJsonSchema; capacityOwner?:string; capacityPriority?:"foreground"|"background"; taskHeader?: string; reasoningEffort?:"low"|"medium"|"high"; signal:AbortSignal; webSearch?:true}, fetcher:typeof fetch=fetch):Promise<DirectModelResult> {
 const items:Record<string,unknown>[]=[];
 for(const message of input.messages){
  if(message.role==="assistant"&&message.responsesContent){items.push(...message.responsesContent);continue;}
  if(message.role==="tool"){items.push({type:"function_call_output",call_id:message.tool_call_id,output:message.content});continue;}
  if(message.content){
   const content=typeof message.content==="string"?message.content:message.content.map(part=>{
    if(part.type==="text")return {type:"input_text",text:part.text};
    if(part.type==="image_url"){const image=part.image_url as {url:string;detail?:string};return {type:"input_image",image_url:image.url,...(image.detail?{detail:image.detail}:{})};}
    throw new LlmCallFailure("invalid_output",false,true);
   });
   items.push({role:message.role,content});
  }
  for(const call of message.tool_calls??[])items.push({type:"function_call",call_id:call.id,name:call.function.name,arguments:call.function.arguments});
 }
 const toolOptions = input.webSearch
  ? {tools:[{type:"web_search"}],tool_choice:{type:"web_search"},max_tool_calls:1}
  : input.tools?.length
   ? {tools:input.tools.map(tool=>({type:"function",...tool.function,strict:false})),tool_choice:"auto"}
   : {text:{format:input.jsonSchema?{type:"json_schema",...input.jsonSchema,strict:true}:{type:"json_object"}}};
 const response=await diagnosticFetch(fetcher,input.connection.baseUrl+"/responses",{method:"POST",headers:{"content-type":"application/json",Authorization:"Bearer "+input.connection.apiKey,...(input.capacityOwner?{"x-albarque-owner":input.capacityOwner}:{}),...(input.taskHeader?{"x-albarque-task":input.taskHeader}:{}),"x-albarque-priority":input.capacityPriority??"background"},body:JSON.stringify({model:input.model,input:items,store:false,stream:false,include:input.webSearch?[]:["reasoning.encrypted_content"],reasoning:{effort:input.reasoningEffort??"medium"},max_output_tokens:input.webSearch?1300:(input.connection.maxTokens??16384),...toolOptions}),signal:input.signal,cache:"no-store",redirect:"error"});
 const usageId = readUsageId(response);
 if(response.status===413&&response.headers.get("x-albarque-capacity")==="wait")throw new LlmCallFailure("capacity_request_too_large",false,true);
 if(response.status===429&&response.headers.get("x-albarque-capacity")==="wait")throw new LlmCallFailure("capacity_wait",false,true);
 if(!response.ok){const failure=httpFailure(response,"provider_http");if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 if(!response.body){const failure=new LlmCallFailure("unreachable",true);if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 const reader=response.body.getReader(),decoder=new TextDecoder();let raw="",size=0;
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4_000_000)throw new LlmCallFailure("invalid_output",true);raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}catch(error){const failure=diagnosedFailure(error,"provider_response");if(usageId&&!failure.usageLedgerIds?.length)failure.usageLedgerIds=[usageId];throw failure;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 let value;try{value=JSON.parse(raw);}catch{const failure=new LlmCallFailure("invalid_output",true);if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 if(!["completed","incomplete"].includes(value.status)||!Array.isArray(value.output)){const failure=new LlmCallFailure("unreachable",true);if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 if(value.status==="incomplete"&&value.incomplete_details?.reason!=="max_output_tokens"){const failure=new LlmCallFailure("invalid_output",true);if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 const toolCalls=value.output.filter((item:Record<string,unknown>)=>item.type==="function_call").map((item:{call_id:string;name:string;arguments:string})=>({id:item.call_id,type:"function" as const,function:{name:item.name,arguments:item.arguments}}));
 if(toolCalls.some((call:{id:string;function:{name:string;arguments:string}})=>!call.id||!call.function.name||typeof call.function.arguments!=="string")){const failure=new LlmCallFailure("invalid_output",true);if(usageId)failure.usageLedgerIds=[usageId];throw failure;}
 return {id:value.id,...(usageId?{usageId}:{}),text:value.output.filter((item:Record<string,unknown>)=>item.type==="message").flatMap((item:{content?:{type:string;text?:string}[]})=>item.content??[]).filter((part:{type:string})=>part.type==="output_text").map((part:{text:string})=>part.text).join(""),toolCalls,responsesContent:value.output,stopReason:value.status==="incomplete"?"length":toolCalls.length?"tool_calls":"stop",...(Number.isInteger(value.usage?.input_tokens)&&Number.isInteger(value.usage?.output_tokens)?{usage:{prompt_tokens:value.usage.input_tokens,completion_tokens:value.usage.output_tokens,total_tokens:value.usage.total_tokens,prompt_tokens_details:value.usage.input_tokens_details,completion_tokens_details:value.usage.output_tokens_details}}:{})};
}
