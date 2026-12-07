import {directConnection} from "./direct-provider";
export type MemoryEmbeddingConfig={baseUrl:string;apiKey:string;model:string};
export type MemoryPassage={ordinal:number;start:number;end:number;text:string;embedding:number[]};
export function memoryEmbeddingConfig(env:Record<string,string|undefined>=process.env):MemoryEmbeddingConfig|undefined{
 if(!env.ALBARQUE_MEMORY_EMBEDDING)return undefined;
 let value:MemoryEmbeddingConfig&{useProductRuntime?:boolean};try{value=JSON.parse(env.ALBARQUE_MEMORY_EMBEDDING);}catch{throw new Error("MEMORY_EMBEDDING_CONFIGURATION_INVALID");}
 if(!value||typeof value!=="object"||typeof value.model!=="string"||!value.model)throw new Error("MEMORY_EMBEDDING_CONFIGURATION_INVALID");
 if(value.useProductRuntime===true){
  if(!env.ALBARQUE_RUNTIME_URL||!env.ALBARQUE_RUNTIME_TOKEN)throw new Error("MEMORY_EMBEDDING_CONFIGURATION_INVALID");
  value={model:value.model,baseUrl:env.ALBARQUE_RUNTIME_URL.replace(/\/$/,"")+"/memory",apiKey:env.ALBARQUE_RUNTIME_TOKEN};
 }
 const connection=directConnection("memory",{ALBARQUE_DIRECT_CONNECTIONS:JSON.stringify({memory:value})});
 return {...connection,model:value.model};
}
function validVector(v:unknown):v is number[]{return Array.isArray(v)&&v.length===768&&v.every(n=>typeof n==="number"&&Number.isFinite(n))&&Math.abs(v.reduce((s,n)=>s+n*n,0)-1)<.02;}
async function request(path:string,body:unknown,config:MemoryEmbeddingConfig,fetcher:typeof fetch,timeoutMs:number){
 const response=await fetcher(config.baseUrl+path,{method:"POST",headers:{"content-type":"application/json",Authorization:"Bearer "+config.apiKey},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs),cache:"no-store",redirect:"error"});
 if(!response.ok)throw new Error("MEMORY_EMBEDDING_UNAVAILABLE");return response.json();
}
export async function embedMemoryTexts(texts:string[],config:MemoryEmbeddingConfig,fetcher:typeof fetch=fetch,timeoutMs=20000){
 const data=await request("/embeddings",{model:config.model,dimensions:768,input:texts,input_type:"query"},config,fetcher,timeoutMs);
 if(data.model!==config.model||!Array.isArray(data.data)||data.data.length!==texts.length)throw new Error("MEMORY_EMBEDDING_INVALID");
 const ordered=[...data.data].sort((a,b)=>a.index-b.index);
 if(ordered.some((r,i)=>r.index!==i||!validVector(r.embedding)))throw new Error("MEMORY_EMBEDDING_INVALID");
 return ordered.map(r=>r.embedding as number[]);
}
export async function embedMemoryPassages(text:string,config:MemoryEmbeddingConfig,fetcher:typeof fetch=fetch){
 const data=await request("/passages",{model:config.model,input:text},config,fetcher,120000);
 if(data.model!==config.model||!Array.isArray(data.passages)||!data.passages.length)throw new Error("MEMORY_EMBEDDING_INVALID");
 const chars=Array.from(text);let last=0;
 for(const [i,p]of data.passages.entries()){
  if(p.ordinal!==i||!Number.isInteger(p.start)||!Number.isInteger(p.end)||p.start<0||p.start>last||i===0&&p.start!==0||p.end<=last||p.text!==chars.slice(p.start,p.end).join("")||!validVector(p.embedding))throw new Error("MEMORY_EMBEDDING_INVALID");
  last=p.end;
 }
 if(last!==chars.length)throw new Error("MEMORY_SOURCE_INCOMPLETE");
 return data.passages as MemoryPassage[];
}

export async function rerankMemorySources<T extends {title:string;excerpt:string}>(query:string,sources:T[],config:MemoryEmbeddingConfig,fetcher:typeof fetch=fetch){
 if(!sources.length)return sources;
 const data=await request("/rerank",{model:config.model,query,documents:sources.map(s=>s.title+"\n"+s.excerpt)},config,fetcher,10000);
 if(data.model!==config.model||!Array.isArray(data.ranking)||data.ranking.length!==sources.length||new Set(data.ranking.map((r:{index:number})=>r.index)).size!==sources.length||data.ranking.some((r:{index:number;score:number})=>!Number.isInteger(r.index)||r.index<0||r.index>=sources.length||!Number.isFinite(r.score)||r.score<0||r.score>1))throw new Error("MEMORY_RERANK_INVALID");
 return data.ranking.map((r:{index:number;score:number})=>({...sources[r.index],rerank_score:r.score}))as T[];
}
