// @vitest-environment node
import {expect,it,vi} from "vitest";
import {callDirectModel,directConnection} from "./direct-provider";
const input={connection:{baseUrl:"https://api.minimaxi.com/anthropic/v1",apiKey:"private",protocol:"anthropic" as const},model:"MiniMax-M3",messages:[{role:"user" as const,content:"こんにちは"}],signal:AbortSignal.timeout(1000)};
function events(values:unknown[]){return new Response(values.map(v=>"data: "+JSON.stringify(v)+"\n\n").join(""));}
it("uses native Messages, assembles tool JSON and keeps cumulative usage",async()=>{
 const fetcher=vi.fn().mockResolvedValue(events([
  {type:"message_start",message:{id:"r1",usage:{input_tokens:12,output_tokens:1}}},
  {type:"content_block_start",index:1,content_block:{type:"tool_use",id:"tool1",name:"search_memory"}},
  {type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'{"query":'}},
  {type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'"森田"}'}},
  {type:"message_delta",usage:{output_tokens:7}},{type:"message_stop"}]));
 const result=await callDirectModel(input,fetcher);
 expect(result).toMatchObject({id:"r1",toolCalls:[{id:"tool1",function:{name:"search_memory",arguments:'{"query":"森田"}'}}],usage:{prompt_tokens:12,completion_tokens:7,total_tokens:19}});
 expect(fetcher.mock.calls[0][0]).toBe("https://api.minimaxi.com/anthropic/v1/messages");
 expect(fetcher.mock.calls[0][1].headers).toMatchObject({"x-api-key":"private","anthropic-version":"2023-06-01"});
 expect(fetcher.mock.calls[0][1].redirect).toBe("error");
});
it("preserves assistant tool-use and user tool-results in the provider conversation",async()=>{
 const fetcher=vi.fn().mockResolvedValue(events([{type:"message_stop"}]));
 await callDirectModel({...input,messages:[...input.messages,{role:"assistant",content:null,tool_calls:[{id:"t",type:"function",function:{name:"search_memory",arguments:'{"query":"name"}'}}]},{role:"tool",tool_call_id:"t",content:'{"matches":[]}'}]},fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body).messages).toEqual([
  {role:"user",content:[{type:"text",text:"こんにちは"}]},
  {role:"assistant",content:[{type:"tool_use",id:"t",name:"search_memory",input:{query:"name"}}]},
  {role:"user",content:[{type:"tool_result",tool_use_id:"t",content:'{"matches":[]}'}]}]);
});
it("never accepts a truncated Anthropic stream as completion",async()=>{
 const fetcher=vi.fn().mockResolvedValue(events([{type:"content_block_delta",delta:{type:"text_delta",text:"partial"}}]));
 await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({uncertain:true});
 expect(fetcher).toHaveBeenCalledTimes(1);
});
it("finishes at message_stop and cancels the open stream",async()=>{
 let canceled=false;
 const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{}"}}\n\ndata: {"type":"message_stop"}\n\n'));},cancel(){canceled=true;}});
 expect((await callDirectModel(input,vi.fn().mockResolvedValue(new Response(body)))).text).toBe("{}");
 expect(canceled).toBe(true);
});
it("retains the explicit protocol in exact-account configuration",()=>{
 expect(directConnection("selected",{ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({selected:input.connection})}).protocol).toBe("anthropic");
});

it("preserves thinking signatures unchanged across tool turns",async()=>{
 const eventsBody=events([
  {type:"content_block_start",index:0,content_block:{type:"thinking",thinking:"",signature:""}},
  {type:"content_block_delta",index:0,delta:{type:"thinking_delta",thinking:"private reasoning"}},
  {type:"content_block_delta",index:0,delta:{type:"signature_delta",signature:"signed-reasoning"}},
  {type:"content_block_start",index:1,content_block:{type:"tool_use",id:"t",name:"search_memory",input:{}}},
  {type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'{"query":"fact"}'}},
  {type:"message_stop"}]);
 const first=await callDirectModel(input,vi.fn().mockResolvedValue(eventsBody));
 const fetcher=vi.fn().mockResolvedValue(events([{type:"message_stop"}]));
 await callDirectModel({...input,messages:[...input.messages,{role:"assistant",content:null,tool_calls:first.toolCalls,anthropicContent:first.anthropicContent},{role:"tool",tool_call_id:"t",content:"evidence"}]},fetcher);
 const sent=JSON.parse(fetcher.mock.calls[0][1].body).messages[1].content;
 expect(sent[0]).toEqual({type:"thinking",thinking:"private reasoning",signature:"signed-reasoning"});
 expect(sent[1]).toMatchObject({type:"tool_use",id:"t",input:{query:"fact"}});
 expect(first.text).not.toContain("private reasoning");
});

it("includes cached input tokens and requires final output accounting",async()=>{
 const fetcher=vi.fn().mockResolvedValue(events([
  {type:"message_start",message:{usage:{input_tokens:10,cache_read_input_tokens:20,cache_creation_input_tokens:3,output_tokens:0}}},
  {type:"message_delta",usage:{output_tokens:2}},{type:"message_stop"}]));
 expect((await callDirectModel(input,fetcher)).usage).toEqual({prompt_tokens:33,completion_tokens:2,total_tokens:35,prompt_tokens_details:{cached_tokens:20,cache_write_tokens:3}});
 fetcher.mockResolvedValueOnce(events([{type:"message_start",message:{usage:{input_tokens:10,output_tokens:0}}},{type:"message_stop"}]));
 expect((await callDirectModel(input,fetcher)).usage).toBeUndefined();
});

it("bounds MiniMax Flash reasoning explicitly without changing other providers",async()=>{
 const fetcher=vi.fn().mockImplementation(async()=>events([{type:"message_stop"}]));
 await callDirectModel({...input,model:"MiniMax-M3.1-Flash"},fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({max_tokens:8192,output_config:{effort:"medium"}});
 await callDirectModel({...input,model:"claude-sonnet-fixture"},fetcher);
 expect(JSON.parse(fetcher.mock.calls[1][1].body)).not.toHaveProperty("output_config");
});
it("reports an exhausted reasoning budget and final MiniMax input accounting",async()=>{
 const fetcher=vi.fn().mockResolvedValue(events([
  {type:"message_start",message:{usage:{input_tokens:0,output_tokens:0}}},
  {type:"content_block_start",index:0,content_block:{type:"thinking",thinking:"",signature:""}},
  {type:"content_block_delta",index:0,delta:{type:"thinking_delta",thinking:"bounded internal reasoning"}},
  {type:"message_delta",delta:{stop_reason:"max_tokens"},usage:{input_tokens:44,output_tokens:8192}},
  {type:"message_stop"}]));
 const result=await callDirectModel({...input,model:"MiniMax-M3.1-Flash"},fetcher);
 expect(result).toMatchObject({text:"",stopReason:"max_tokens",usage:{prompt_tokens:44,completion_tokens:8192,total_tokens:8236}});
});
it("converts inline image data to native Anthropic base64 blocks", async () => {
 const fetcher=vi.fn().mockResolvedValue(events([{type:"message_stop"}]));
 await callDirectModel({...input,messages:[{role:"user",content:[{type:"text",text:"Read this poster"},{type:"image_url",image_url:{url:"data:image/png;base64,iVBORw0KGgo="}}]}]},fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body).messages[0].content[1]).toEqual({type:"image",source:{type:"base64",media_type:"image/png",data:"iVBORw0KGgo="}});
});

it("sends no temperature to current Claude models, which reject it", async () => {
 const fetcher = vi.fn().mockImplementation(async () => events([{ type: "message_stop" }]));
 await callDirectModel({ ...input, model: "claude-opus-5-5" }, fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty("temperature");
 await callDirectModel(input, fetcher);
 expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ temperature: 0.3 });
});

it("gives Claude room to think, and sends effort and caching only to Anthropic itself", async () => {
 const fetcher = vi.fn().mockImplementation(async () => events([{ type: "message_stop" }]));
 const anthropic = { baseUrl: "https://api.anthropic.com/v1", apiKey: "k", protocol: "anthropic" as const };
 const tools = [{ type: "function" as const, function: { name: "search_memory", description: "", parameters: {} } }];
 const sent = async (patch: Partial<Parameters<typeof callDirectModel>[0]>) => {
  await callDirectModel({ ...input, connection: anthropic, model: "claude-sonnet-5-5", reasoningEffort: "low", ...patch }, fetcher);
  return JSON.parse(fetcher.mock.calls.at(-1)![1].body);
 };
 expect(await sent({ tools })).toMatchObject({ max_tokens: 16384, output_config: { effort: "low" }, cache_control: { type: "ephemeral" } });
 expect(await sent({})).not.toHaveProperty("cache_control");
 expect(await sent({ model: "claude-haiku-4-5-20251001" })).not.toHaveProperty("output_config");
 const gateway = await sent({ connection: input.connection, model: "anthropic/claude-opus-5-5", tools });
 for (const field of ["temperature", "output_config", "cache_control"]) expect(gateway).not.toHaveProperty(field);
 expect(gateway.max_tokens).toBe(16384);
});

it("keeps a tool call whose arguments are not JSON, so the model can be told", async () => {
 const fetcher = vi.fn().mockResolvedValue(events([
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "search_memory", input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"query\":" } },
  { type: "message_stop" }]));
 const result = await callDirectModel(input, fetcher);
 expect(result.toolCalls[0].function.arguments).toBe("{\"query\":");
 expect(result.anthropicContent?.[0]).toMatchObject({ type: "tool_use", input: {} });
});
