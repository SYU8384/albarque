// @vitest-environment node
import {afterEach,expect,it,vi} from "vitest";
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>{throw new Error("inject db");}}));
import {searchAgentMemoryDetailed,conversationAgentContext,refreshAgentMemoryIndex,approvedAgentMemoryContext} from "./agent-memory";
import {embedMemoryTexts} from "./memory-embeddings";
afterEach(()=>vi.unstubAllEnvs());
it("scopes lexical memory lookup to its owner and reports semantic indexing disabled",async()=>{
 vi.stubEnv("ALBARQUE_MEMORY_EMBEDDING","");const rpc=vi.fn().mockResolvedValue({data:[{source_id:"source"}],error:null});
 expect(await searchAgentMemoryDetailed("owner","facts",50,{rpc} as never)).toEqual({sources:[{source_id:"source"}],semantic:"disabled"});
 expect(rpc).toHaveBeenCalledWith("om_search_agent_memory",expect.objectContaining({p_user_id:"owner",p_limit:20,p_embedding:null}));
});
it("does not read another owner's conversation history",async()=>{
 const q:any={select:vi.fn(()=>q),eq:vi.fn(()=>q),is:vi.fn(()=>q),maybeSingle:vi.fn().mockResolvedValue({data:null,error:null})};
 const from=vi.fn(()=>q);await expect(conversationAgentContext("owner","foreign",{from} as never)).rejects.toThrow("CONVERSATION_NOT_FOUND");
 expect(from).toHaveBeenCalledTimes(1);expect(q.eq).toHaveBeenCalledWith("user_id","owner");
});
it("refuses index writes without a configured embedding provider",async()=>{
 vi.stubEnv("ALBARQUE_MEMORY_EMBEDDING","");const rpc=vi.fn();await expect(refreshAgentMemoryIndex("owner",{rpc} as never)).rejects.toThrow("MEMORY_EMBEDDING_SETUP_REQUIRED");expect(rpc).not.toHaveBeenCalled();
});
it("checks dimensions and matches response indices before accepting embeddings",async()=>{
 const config={baseUrl:"https://embedding.test/v1",apiKey:"private",model:"embedding-model"};
 const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({model:"embedding-model",data:[{index:0,embedding:[1,2]}]})));
 await expect(embedMemoryTexts(["facts"],config,fetcher)).rejects.toThrow("MEMORY_EMBEDDING_INVALID");
 const vector=Array.from({length:768},()=>1/Math.sqrt(768));
 fetcher.mockResolvedValueOnce(new Response(JSON.stringify({model:"embedding-model",data:[{index:1,embedding:vector},{index:0,embedding:vector}]})));
 expect(await embedMemoryTexts(["first","second"],config,fetcher)).toEqual([vector,vector]);
});

it("always supplies owner-scoped approved memory independently of draft similarity",async()=>{
 const limit=vi.fn().mockResolvedValue({data:[{source_kind:"memory",source_id:"a",title:"approved",body:"Approved identity",observed_at:"2001-01-01"},{source_kind:"memory",source_id:"b",title:"large",body:"b".repeat(17000),observed_at:"2001-01-01"}],error:null});
 const q:any={eq:vi.fn(()=>q),order:vi.fn(()=>q),limit};
 const metadata:any={select:vi.fn(()=>metadata),eq:vi.fn(()=>metadata),in:vi.fn(()=>metadata),then:(resolve:any)=>Promise.resolve({data:[{id:"a",section:"user_profile",reconciliation:{}},{id:"b",section:"durable_memory",reconciliation:{}}],error:null}).then(resolve)};
 const from=vi.fn(()=>metadata);
 const rpc=vi.fn(()=>q),result=await approvedAgentMemoryContext("owner",{rpc,from}as never);
 expect(rpc).toHaveBeenCalledWith("om_agent_memory_index_sources",{p_user_id:"owner"});
 expect(q.eq).toHaveBeenCalledWith("source_kind","memory");
 expect(from).toHaveBeenCalledExactlyOnceWith("canonical_memory_entries");
 expect(metadata.select).toHaveBeenCalledWith("id,section,reconciliation");
 expect(metadata.eq).toHaveBeenCalledWith("user_id","owner");
 expect(metadata.eq).toHaveBeenCalledWith("status","active");
 expect(metadata.in).toHaveBeenCalledWith("id",["a","b"]);
 expect(result.sources[0]).toMatchObject({approved:true,body:"Approved identity"});
 expect(result.sources[1]).toMatchObject({approved:true,bodyOmitted:true});
 expect(result.truncated).toBe(true);
 expect(result.notice).toContain("synthetic previews");
});
it("excludes expired approved memories and retains current standing preferences",async()=>{
 const rows=[{source_kind:"memory",source_id:"expired",title:"old",body:"Old obligation",observed_at:"2001-01-01"},{source_kind:"memory",source_id:"current",title:"preference",body:"Standing preference",observed_at:"2001-01-01"}];
 const q:any={eq:()=>q,order:()=>q,limit:async()=>({data:rows,error:null})};
 const metadata:any={select:()=>metadata,eq:()=>metadata,in:()=>metadata,then:(resolve:any)=>Promise.resolve({data:[{id:"expired",section:"durable_memory",reconciliation:{noteLearning:{expiresOn:"2000-01-01"}}},{id:"current",section:"preferences",reconciliation:{}}],error:null}).then(resolve)};
 const result=await approvedAgentMemoryContext("owner",{rpc:()=>q,from:()=>metadata}as never);
 expect(result.sources).toEqual([expect.objectContaining({source_id:"current",body:"Standing preference",approved:true})]);
});
it("fails closed when approved-memory freshness cannot be checked",async()=>{
 const q:any={eq:()=>q,order:()=>q,limit:async()=>({data:[{source_id:"memory"}],error:null})};
 const metadata:any={select:()=>metadata,eq:()=>metadata,in:()=>metadata,then:(resolve:any)=>Promise.resolve({data:null,error:{message:"unavailable"}}).then(resolve)};
 await expect(approvedAgentMemoryContext("owner",{rpc:()=>q,from:()=>metadata}as never)).rejects.toThrow("MEMORY_TIMING_UNAVAILABLE");
});
it("fails closed if the approved memory baseline cannot be read",async()=>{
 const q:any={eq:()=>q,order:()=>q,limit:async()=>({data:null,error:{message:"private"}})};
 await expect(approvedAgentMemoryContext("owner",{rpc:()=>q}as never)).rejects.toThrow("MEMORY_APPROVED_CONTEXT_UNAVAILABLE");
});
