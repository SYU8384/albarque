import { beforeEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({ gateway:vi.fn(), writes:[] as Array<{table:string;value:unknown}> }));
vi.mock("./llm-gateway",()=>({llmGateway:mocks.gateway,LlmGatewayError:class extends Error {uncertain=false;}}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>({
  from(table:string) {
    const chain = {
      select(){return chain;}, eq(){return chain;}, maybeSingle:async()=>({data:null,error:null}),
      insert(value:unknown){mocks.writes.push({table,value});return chain;},
      update(value:unknown){mocks.writes.push({table,value});return chain;},
      then(resolve:(value:unknown)=>unknown){return Promise.resolve({data:null,error:null}).then(resolve);},
    }; return chain;
  },
})}));
import { applyLlmCommand } from "./llm-admin-store";
beforeEach(()=>{
  mocks.writes.length=0;
  mocks.gateway.mockReset().mockResolvedValue({connections:[],providers:[
    {id:"minimax",name:"MiniMax",authMethods:[{id:"api-cn",label:"China"}],models:[{id:"MiniMax-M3",name:"M3",capabilities:["text"]}]},
    {id:"minimax-portal",name:"Portal",authMethods:[],models:[]},
  ]});
});
it.each([
  [{provider:"minimax"}, /Choose a connection method/],
  [{provider:"minimax",authMethodId:"untrusted-endpoint"}, /connection method is unavailable/],
  [{provider:"minimax-portal"}, /does not support API-key/],
  [{provider:"minimax",authMethodId:"api-cn",modelKey:"made-up-model"}, /Choose a model offered/],
])("rejects unsupported setup before sending or storing the key: %j",async(input,message)=>{
  await expect(applyLlmCommand("admin",{action:"configure",name:"Test",credential:"synthetic-secret",...input})).rejects.toThrow(message);
  expect(mocks.gateway.mock.calls.map(([action])=>action)).toEqual(["inventory"]);
  expect(JSON.stringify(mocks.writes)).not.toContain("synthetic-secret");
});