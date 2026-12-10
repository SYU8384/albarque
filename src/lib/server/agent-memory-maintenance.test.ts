// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({index:vi.fn(),embedding:vi.fn(),ai:vi.fn()}));
vi.mock("./agent-memory",()=>({refreshAgentMemoryIndex:m.index}));
vi.mock("./memory-embeddings",()=>({memoryEmbeddingConfig:m.embedding}));
vi.mock("./ai-capabilities",()=>({getAiCapabilities:m.ai}));
vi.mock("./model-call",()=>({callModel:vi.fn()}));
vi.mock("./agent-usage",()=>({recordAgentUsageEvent:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
import {processAgentMemoryBatch} from "./agent-memory-maintenance";

function database(){
 const rpc=vi.fn(async(name:string)=>{
  if(name==="om_claim_agent_memory_work")return {data:[{user_id:"owner",token:"t",generation:1}],error:null};
  if(name==="om_agent_summary_plan")return {data:null,error:null};
  return {data:true,error:null};
 });
 return {rpc} as never as Parameters<typeof processAgentMemoryBatch>[1]&{rpc:typeof rpc};
}
beforeEach(()=>{m.index.mockReset();m.embedding.mockReset();m.ai.mockReset().mockResolvedValue({available:false});});

it("runs conversation summaries without an embedding model instead of failing every pass",async()=>{
 m.embedding.mockReturnValue(undefined);
 const db=database();
 await expect(processAgentMemoryBatch(undefined,db)).resolves.toEqual({processed:1,indexed:0,passages:0,summaries:0});
 expect(m.index).not.toHaveBeenCalled();
 expect(db.rpc).toHaveBeenCalledWith("om_agent_summary_plan",{p_user_id:"owner"});
 expect(db.rpc).toHaveBeenCalledWith("om_finish_agent_memory_work",{p_user_id:"owner",p_token:"t",p_generation:1,p_more:false});
});

it("still indexes when an embedding model is set up",async()=>{
 m.embedding.mockReturnValue({model:"embed"});
 m.index.mockResolvedValue({indexed:2,passages:5,remaining:0});
 await expect(processAgentMemoryBatch(undefined,database())).resolves.toMatchObject({indexed:2,passages:5});
});
