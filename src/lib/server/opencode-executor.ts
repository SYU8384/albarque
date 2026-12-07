export type OpenCodeTenant = {baseUrl:string;authorization:string;directory:string;agent:string;providerIds:Record<string,string>;versionedProviders?:boolean};
type Env={ALBARQUE_OPENCODE_TENANTS?:string};
export function openCodeTenant(userId:string,env:Env=process.env as Env):OpenCodeTenant {
  let tenants:Record<string,OpenCodeTenant>;
  try{tenants=JSON.parse(env.ALBARQUE_OPENCODE_TENANTS??"{}");}catch{throw new Error("OPENCODE_CONFIGURATION_INVALID");}
  const tenant=tenants[userId];
  if(!tenant||typeof tenant.authorization!=="string"||!tenant.authorization||/[\r\n]/.test(tenant.authorization)||typeof tenant.directory!=="string"||!tenant.directory.startsWith("/")||tenant.directory.split("/").includes("..")||typeof tenant.agent!=="string"||!tenant.agent)throw new Error("OPENCODE_SETUP_REQUIRED");
  if(!tenant.providerIds||typeof tenant.providerIds!=="object"||Array.isArray(tenant.providerIds)||Object.values(tenant.providerIds).some(v=>typeof v!=="string"||!v))throw new Error("OPENCODE_PROVIDER_SETUP_REQUIRED");
  const url=new URL(tenant.baseUrl);
  if((url.protocol!=="https:"&&!(url.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(url.hostname)))||url.username||url.password||url.search||url.hash)throw new Error("OPENCODE_CONFIGURATION_INVALID");
  if(Object.entries(tenants).some(([id,t])=>id!==userId&&t.baseUrl===tenant.baseUrl&&t.directory===tenant.directory))throw new Error("OPENCODE_TENANT_DIRECTORY_SHARED");
  return {...tenant,baseUrl:url.toString().replace(/\/$/,"")};
}
export function openCodeProviderId(tenant:OpenCodeTenant,runtimeRef:string,version:number){
 if(tenant.versionedProviders===true){if(!/^[a-zA-Z0-9-]+$/.test(runtimeRef)||!Number.isInteger(version)||version<1)throw new Error("OPENCODE_PROVIDER_SETUP_REQUIRED");return "om-"+runtimeRef+"-v"+version;}
 return tenant.providerIds[runtimeRef+":"+version]??tenant.providerIds[runtimeRef];
}
export function openCodeTaskIds(taskId:string){const key=taskId.replace(/-/g,"");return {sessionId:"ses_om_"+key,messageId:"msg_om_"+key};}
export function openCodeExecutor(tenant:OpenCodeTenant,fetcher:typeof fetch=fetch){
  async function request(path:string,method="GET",body?:unknown,timeoutMs=15000){
    const response=await fetcher(tenant.baseUrl+path,{method,headers:{Authorization:tenant.authorization,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs),cache:"no-store",redirect:"error"}).catch(()=>{throw new Error("OPENCODE_REQUEST_UNCONFIRMED");});
    if(!response.ok)throw new Error(response.status===404?"OPENCODE_NOT_FOUND":response.status===409?"OPENCODE_CONFLICT":"OPENCODE_REQUEST_UNCONFIRMED");
    if(response.status===204)return null;
    const data=await response.json();
    if(!data||typeof data!=="object")throw new Error("OPENCODE_PROTOCOL_ERROR");
    return data;
  }
  const path=(id:string)=>"/api/session/"+encodeURIComponent(id);
  return {
    async create(taskId:string,userId:string,title:string,model:{providerID:string;id:string},parentId?:string){
      const {sessionId}=openCodeTaskIds(taskId);
      const body=await request("/api/session","POST",{id:sessionId,title,agent:tenant.agent,model,location:{directory:tenant.directory},...(parentId?{parentID:parentId}:{}),
        metadata:{albarqueTaskId:taskId,albarqueUserId:userId},
        permissions:[{action:"*",resource:"*",effect:"deny"},{action:"albarque_*",resource:"*",effect:"allow"}]});
      if(body.data?.id!==sessionId)throw new Error("OPENCODE_SESSION_ID_CHANGED");
      return sessionId;
    },
    async verify(sessionId:string,taskId:string,userId:string){
      const body=await request(path(sessionId));const info=body.data;
      if(info?.id!==sessionId||info.metadata?.albarqueTaskId!==taskId||info.metadata?.albarqueUserId!==userId)throw new Error("OPENCODE_SESSION_OWNER_MISMATCH");
    },
    async prompt(sessionId:string,taskId:string,text:string){
      const {messageId}=openCodeTaskIds(taskId);
      const body=await request(path(sessionId)+"/prompt","POST",{id:messageId,text,metadata:{albarqueTaskId:taskId}});
      if(body.data?.id!==messageId)throw new Error("OPENCODE_PROMPT_ID_CHANGED");
    },
    async hasPrompt(sessionId:string,taskId:string){
      try{const body=await request(path(sessionId)+"/message/"+encodeURIComponent(openCodeTaskIds(taskId).messageId));return body.data?.id===openCodeTaskIds(taskId).messageId;}catch(error){if(error instanceof Error&&error.message==="OPENCODE_NOT_FOUND")return false;throw error;}
    },
    async poll(sessionId:string):Promise<{state:"running"}|{state:"succeeded";text:string;usage?:Record<string,unknown>}|{state:"failed"|"interrupted"}>{
      const body=await request(path(sessionId)+"/message?order=desc&limit=100");
      if(!Array.isArray(body.data))throw new Error("OPENCODE_PROTOCOL_ERROR");
      const idle=body.data.find((m:{type?:string})=>m.type==="idle");
      if(!idle)return {state:"running"};
      if(idle.outcome!=="succeeded")return {state:idle.outcome==="interrupted"?"interrupted":"failed"};
      const answer=body.data.find((m:{type?:string;time?:{completed?:number}})=>m.type==="assistant"&&m.time?.completed);
      if(!answer||answer.error||!Array.isArray(answer.content))throw new Error("OPENCODE_RESULT_INVALID");
      const text=answer.content.filter((p:{type?:string;text?:unknown})=>p.type==="text"&&typeof p.text==="string").map((p:{text:string})=>p.text).join("\n");
      if(!text||text.length>200000)throw new Error("OPENCODE_RESULT_INVALID");
      const saved=await request(path(sessionId));
      if(saved.data?.id!==sessionId)throw new Error("OPENCODE_SESSION_ID_CHANGED");
      // Session totals cover every completed model step; a single assistant message is only partial usage.
      return {state:"succeeded",text,usage:saved.data.tokens};
    },
    async interrupt(sessionId:string){
      const body=await request(path(sessionId)+"/interrupt?resume=false","POST");
      if(typeof body?.interrupted!=="boolean")throw new Error("OPENCODE_CANCEL_UNCONFIRMED");
      return body.interrupted as boolean;
    },
  };
}
