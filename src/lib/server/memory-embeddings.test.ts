// @vitest-environment node
import {expect,it,vi} from "vitest";
import {memoryEmbeddingConfig,embedMemoryPassages,rerankMemorySources} from "./memory-embeddings";
const config={baseUrl:"https://memory.test",apiKey:"private",model:"pinned"};
const vector=Array(768).fill(1/Math.sqrt(768));
it("requires complete original Unicode coverage, including the source tail",async()=>{
 const text="😀原文 tail",chars=Array.from(text);
 const good={model:"pinned",passages:[{ordinal:0,start:0,end:chars.length,text,embedding:vector}]};
 const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(good)));
 expect((await embedMemoryPassages(text,config,fetcher))[0].text).toBe(text);
 fetcher.mockResolvedValueOnce(new Response(JSON.stringify({...good,passages:[{...good.passages[0],end:3,text:chars.slice(0,3).join("")}]})));
 await expect(embedMemoryPassages(text,config,fetcher)).rejects.toThrow("MEMORY_SOURCE_INCOMPLETE");
});
it("rejects source rewrites, invalid vectors and mismatched model versions",async()=>{
 for(const patch of [{text:"rewritten"},{embedding:Array(768).fill(1)},{start:1}]){
  const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({model:"pinned",passages:[{ordinal:0,start:0,end:5,text:"facts",embedding:vector,...patch}]})));
  await expect(embedMemoryPassages("facts",config,fetcher)).rejects.toThrow("MEMORY_EMBEDDING_INVALID");
 }
 const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({model:"wrong",passages:[]})));
 await expect(embedMemoryPassages("facts",config,fetcher)).rejects.toThrow("MEMORY_EMBEDDING_INVALID");
});
it("maps reranking only to supplied owned sources and rejects duplicate or foreign indices",async()=>{
 const sources=[{title:"one",excerpt:"a",owner:"u"},{title:"two",excerpt:"b",owner:"u"}];
 const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({model:"pinned",ranking:[{index:1,score:.9},{index:0,score:.1}]})));
 expect((await rerankMemorySources("q",sources,config,fetcher)).map(s=>s.title)).toEqual(["two","one"]);
 for(const indices of [[0,0],[0,2]]){
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({model:"pinned",ranking:indices.map(index=>({index,score:.5}))})));
  await expect(rerankMemorySources("q",sources,config,fetcher)).rejects.toThrow("MEMORY_RERANK_INVALID");
 }
});

it("reuses only an explicitly selected existing product runtime credential",()=>{
 const env={ALBARQUE_MEMORY_EMBEDDING:JSON.stringify({useProductRuntime:true,model:"pinned"}),ALBARQUE_RUNTIME_URL:"https://runtime.test/runtime/",ALBARQUE_RUNTIME_TOKEN:"server-existing"};
 expect(memoryEmbeddingConfig(env)).toEqual({baseUrl:"https://runtime.test/runtime/memory",apiKey:"server-existing",model:"pinned"});
 expect(memoryEmbeddingConfig({...env,ALBARQUE_MEMORY_EMBEDDING:""})).toBeUndefined();
});
it("fails closed when the selected product runtime has no credential",()=>{
 expect(()=>memoryEmbeddingConfig({ALBARQUE_MEMORY_EMBEDDING:JSON.stringify({useProductRuntime:true,model:"pinned"}),ALBARQUE_RUNTIME_URL:"https://runtime.test"})).toThrow("MEMORY_EMBEDDING_CONFIGURATION_INVALID");
});
