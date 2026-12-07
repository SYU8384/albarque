// @vitest-environment node
import {expect,it,vi} from "vitest";
import {callDirectModel,directConnection} from "./direct-provider";
function stream(parts:unknown[],done=true){return new Response(parts.map(p=>"data: "+JSON.stringify(p)+"\n\n").join("")+(done?"data: [DONE]\n\n":""));}
const input={connection:{baseUrl:"https://provider.test/v1",apiKey:"private-key"},model:"chosen",messages:[{role:"user" as const,content:"hello"}],signal:AbortSignal.timeout(1000)};
it("assembles fragmented streaming tool calls and provider usage",async()=>{
 const fetcher=vi.fn().mockResolvedValue(stream([
 {id:"r1",choices:[{index:0,delta:{tool_calls:[{index:0,id:"call1",function:{name:"search_memory",arguments:'{"query":'}}]}}]},
 {choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:'"professor"}'}}]},finish_reason:"tool_calls"}]},
 {choices:[],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}}
 ]));
 expect(await callDirectModel({...input,capacityOwner:"owner-test",capacityPriority:"foreground"},fetcher)).toMatchObject({id:"r1",toolCalls:[{id:"call1",function:{name:"search_memory",arguments:'{"query":"professor"}'}}],usage:{total_tokens:14}});
 const request=fetcher.mock.calls[0];expect(request[0]).toBe("https://provider.test/v1/chat/completions");
 expect(JSON.parse(request[1].body)).toMatchObject({model:"chosen",store:false,stream:true});expect(request[1].redirect).toBe("error");expect(request[1].headers).toMatchObject({"x-albarque-owner":"owner-test","x-albarque-priority":"foreground"});
});
it("rejects a disconnected response without inventing completion or replaying",async()=>{
 const fetcher=vi.fn().mockResolvedValue(stream([{choices:[{delta:{content:"partial"}}]}],false));
 await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({uncertain:true});expect(fetcher).toHaveBeenCalledTimes(1);
});
it("keeps absent usage unknown",async()=>{
 const fetcher=vi.fn().mockResolvedValue(stream([{choices:[{delta:{content:'{}'},finish_reason:"stop"}]}]));
 expect((await callDirectModel(input,fetcher)).usage).toBeUndefined();
});
it.each(["http://provider.test/v1","https://user:password@provider.test","https://provider.test?key=secret"])("rejects unsafe endpoint %s",baseUrl=>{
 expect(()=>directConnection("account",{ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({account:{baseUrl,apiKey:"secret"}})})).toThrow();
});
it("never silently uses a different account",()=>expect(()=>directConnection("missing",{ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({other:input.connection})})).toThrow("DIRECT_CONNECTION_SETUP_REQUIRED"));

it("finishes at the provider DONE boundary without waiting for socket closure",async()=>{
 let canceled=false;
 const body=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));},cancel(){canceled=true;}});
 const fetcher=vi.fn().mockResolvedValue(new Response(body));
 expect((await callDirectModel(input,fetcher)).text).toBe("{}");expect(canceled).toBe(true);
});

it("preserves DeepSeek reasoning for subsequent tool turns without mixing it into the final text",async()=>{
 const fetcher=vi.fn().mockResolvedValue(stream([
  {choices:[{delta:{reasoning_content:"private "}}]},
  {choices:[{delta:{reasoning_content:"reasoning",tool_calls:[{index:0,id:"t",function:{name:"search_memory",arguments:"{}"}}]},finish_reason:"tool_calls"}]}
 ]));
 const response=await callDirectModel(input,fetcher);
 expect(response.reasoningContent).toBe("private reasoning");expect(response.text).toBe("");
 fetcher.mockResolvedValueOnce(stream([{choices:[{delta:{content:"{}"},finish_reason:"stop"}]}]));
 await callDirectModel({...input,messages:[...input.messages,{role:"assistant",content:null,tool_calls:response.toolCalls,reasoning_content:response.reasoningContent},{role:"tool",tool_call_id:"t",content:"evidence"}]},fetcher);
 expect(JSON.parse(fetcher.mock.calls[1][1].body).messages[1].reasoning_content).toBe("private reasoning");
});
it("does not consume any provider data after the DONE boundary",async()=>{
 const body=stream([{choices:[{delta:{content:"{}"},finish_reason:"stop"}]}]);
 const text=await body.text();
 expect((await callDirectModel(input,vi.fn().mockResolvedValue(new Response(text+'data: '+JSON.stringify({error:"late frame"})+String.fromCharCode(10,10))))).text).toBe("{}");
});

it("retains sanitized HTTP rejection diagnostics instead of labeling a bad request unreachable",async()=>{
 const fetcher=vi.fn().mockResolvedValue(new Response('{"error":{"message":"private email and key"}}',{status:400,headers:{"x-request-id":"req-123"}}));
 await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({code:"invalid_output",beforeInference:true,diagnostic:{stage:"provider_http",httpStatus:400,requestId:"req-123"}});
});
it("preserves a safe network cause without storing the error message",async()=>{
 const error=new TypeError("private-token@example.test",{cause:{code:"ECONNRESET"}});
 try{await callDirectModel(input,vi.fn().mockRejectedValue(error));throw new Error("Expected failure");}catch(e){expect(e).toMatchObject({code:"unreachable",uncertain:true,diagnostic:{stage:"provider_http",causeCode:"ECONNRESET"}});expect(JSON.stringify(e)).not.toContain("private-token");}
});
it("passes an explicit schema through Chat Completions", async () => {
 const jsonSchema={name:"today_focus",schema:{type:"object",properties:{},additionalProperties:false}};
 const fetcher=vi.fn().mockResolvedValue(stream([{choices:[{delta:{content:'{}'},finish_reason:"stop"}]}]));
 await callDirectModel({...input,jsonSchema},fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body).response_format).toEqual({type:"json_schema",json_schema:{...jsonSchema,strict:true}});
});
it("propagates x-albarque-task and reads x-albarque-usage-id on success and failure", async () => {
 const u1 = "11111111-1111-4111-8111-111111111111";
 const u2 = "22222222-2222-4222-8222-222222222222";
 const okRes = new Response('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
  status: 200,
  headers: { "x-albarque-usage-id": u1 }
 });
 const fetcher = vi.fn().mockResolvedValue(okRes);
 const result = await callDirectModel({ ...input, taskHeader: "chat_run:turn-9" }, fetcher);
 expect(result.usageId).toBe(u1);
 expect(fetcher.mock.calls[0][1].headers).toMatchObject({ "x-albarque-task": "chat_run:turn-9" });

 const failFetcher = vi.fn().mockResolvedValue(
  new Response('{"error":{"message":"bad"}}', { status: 400, headers: { "x-albarque-usage-id": u2 } })
 );
 await expect(callDirectModel({ ...input, taskHeader: "chat_run:turn-10" }, failFetcher)).rejects.toMatchObject({
  code: "invalid_output",
  usageLedgerIds: [u2]
 });
});
