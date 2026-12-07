// @vitest-environment node
import {expect,it,vi} from "vitest";
import {callDirectModel} from "./direct-provider";
import {workflowReasoning} from "../llm-reasoning";
const input={connection:{baseUrl:"https://broker.test/v1",apiKey:"transport",protocol:"openai-responses" as const},model:"gpt-6-luna",messages:[{role:"user" as const,content:"Return JSON"}],reasoningEffort:"high" as const,signal:AbortSignal.timeout(1000)};
it("preserves encrypted reasoning, tool IDs, images and exact usage across stateless turns",async()=>{
 const output=[{type:"reasoning",id:"rs_1",summary:[],encrypted_content:"opaque"},{type:"function_call",id:"fc_1",call_id:"call_1",name:"search_memory",arguments:'{"query":"x"}'}];
 const fetcher=vi.fn().mockResolvedValue(Response.json({id:"resp_1",status:"completed",output,usage:{input_tokens:11,output_tokens:40,total_tokens:51,input_tokens_details:{cached_tokens:5,cache_write_tokens:6},output_tokens_details:{reasoning_tokens:35}}}));
 const first=await callDirectModel({...input,tools:[{type:"function",function:{name:"search_memory",description:"Search",parameters:{type:"object"}}}]},fetcher);
 expect(first).toMatchObject({toolCalls:[{id:"call_1"}],usage:{prompt_tokens:11,completion_tokens:40,total_tokens:51,prompt_tokens_details:{cached_tokens:5,cache_write_tokens:6},completion_tokens_details:{reasoning_tokens:35}}});
 fetcher.mockResolvedValue(Response.json({id:"resp_2",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"{}"}]}]}));
 const second=await callDirectModel({...input,messages:[...input.messages,{role:"assistant",content:null,responsesContent:first.responsesContent,tool_calls:first.toolCalls},{role:"tool",tool_call_id:"call_1",content:"evidence"},{role:"user",content:[{type:"image_url",image_url:{url:"data:image/png;base64,fixture"}}]}]},fetcher);
 expect(second.text).toBe("{}");expect(second.usage).toBeUndefined();
 const body=JSON.parse(fetcher.mock.calls[1][1].body);
 expect(body).toMatchObject({store:false,stream:false,reasoning:{effort:"high"},max_output_tokens:16384,text:{format:{type:"json_object"}}});
 expect(body.input.slice(1,3)).toEqual(output);expect(body.input[3]).toEqual({type:"function_call_output",call_id:"call_1",output:"evidence"});
 expect(body.input[4].content[0].type).toBe("input_image");expect(fetcher.mock.calls[0][0]).toBe("https://broker.test/v1/responses");
});
it("fails closed on incomplete outcomes and does not retry",async()=>{
 const fetcher=vi.fn().mockResolvedValue(Response.json({status:"failed",error:{message:"secret"}}));
 await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({uncertain:true});expect(fetcher).toHaveBeenCalledTimes(1);
 fetcher.mockResolvedValue(Response.json({status:"incomplete",incomplete_details:{reason:"max_output_tokens"},output:[]}));
 expect((await callDirectModel(input,fetcher)).stopReason).toBe("length");
});
it("uses bounded workflow reasoning without changing model selection",()=>{
 expect(workflowReasoning("email_research")).toBe("high");expect(workflowReasoning("chat")).toBe("high");expect(workflowReasoning("triage_email_event")).toBe("low");expect(workflowReasoning("draft_outreach_email")).toBe("medium");
 expect(workflowReasoning("evaluate_email_policies")).toBe("low");expect(workflowReasoning("evaluate_email_label_intent")).toBe("low");expect(workflowReasoning("compile_email_label_intent")).toBe("medium");
});

it("identifies local capacity refusal as safely deferrable before inference",async()=>{const fetcher=vi.fn().mockResolvedValue(new Response("{}",{status:429,headers:{"x-albarque-capacity":"wait"}}));await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({code:"capacity_wait",uncertain:false,beforeInference:true});expect(fetcher).toHaveBeenCalledTimes(1);});

it("isolates an oversized request before inference",async()=>{const fetcher=vi.fn().mockResolvedValue(new Response("{}",{status:413,headers:{"x-albarque-capacity":"wait"}}));await expect(callDirectModel(input,fetcher)).rejects.toMatchObject({code:"capacity_request_too_large",beforeInference:true,uncertain:false});});

it("passes an explicit strict schema without changing the default JSON contract", async () => {
 const jsonSchema={name:"today_focus",schema:{type:"object",additionalProperties:false,properties:{work:{type:"array"}},required:["work"]}};
 const fetcher=vi.fn().mockResolvedValue(Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:'{"work":[]}'}]}]}));
 await callDirectModel({...input,jsonSchema},fetcher);
 expect(JSON.parse(fetcher.mock.calls[0][1].body).text.format).toEqual({type:"json_schema",...jsonSchema,strict:true});
});
