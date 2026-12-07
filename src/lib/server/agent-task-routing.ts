import {openCodeTenant} from "./opencode-executor";
import {configuredConnection} from "./model-call/connection";
type ExecutionEnv={ALBARQUE_DESKTOP?:string;ALBARQUE_OPENCODE_TENANTS?:string;ALBARQUE_DIRECT_CONNECTIONS?:string;ALBARQUE_RUNTIME_URL?:string;ALBARQUE_RUNTIME_TOKEN?:string};
/** Execution policy is server-owned. A configured tenant profile handles background work. */
export function selectAgentTaskBackend(userId:string,env:ExecutionEnv=process.env as ExecutionEnv,model?:{provider:string;modelKey:string}):"native"|"opencode" {
  // Luna tool reasoning runs through the native Responses adapter, chosen before admission.
  // The desktop app has no broker: Luna, like any model there, runs on the user's own key below.
  if(model?.provider==="openai"&&model.modelKey==="gpt-6-luna"&&env.ALBARQUE_DESKTOP!=="1"){
    if(env.ALBARQUE_RUNTIME_URL?.trim()&&env.ALBARQUE_RUNTIME_TOKEN?.trim())return "native";
    throw new Error("TASK_EXECUTION_UNAVAILABLE");
  }
  let tenants:unknown;
  try{tenants=JSON.parse(env.ALBARQUE_OPENCODE_TENANTS??"{}");}catch{throw new Error("TASK_EXECUTION_UNAVAILABLE");}
  if(!tenants||typeof tenants!=="object"||Array.isArray(tenants))throw new Error("TASK_EXECUTION_UNAVAILABLE");
  if(Object.hasOwn(tenants,userId)){openCodeTenant(userId,env);return "opencode";}
  if(env.ALBARQUE_RUNTIME_URL?.trim()&&env.ALBARQUE_RUNTIME_TOKEN?.trim())return "native";
  let connections:unknown;
  try{connections=JSON.parse(env.ALBARQUE_DIRECT_CONNECTIONS??"{}");}catch{throw new Error("TASK_EXECUTION_UNAVAILABLE");}
  if(connections&&typeof connections==="object"&&!Array.isArray(connections)){
    for(const key of Object.keys(connections)){
      try{configuredConnection((connections as Record<string,unknown>)[key]);return "native";}catch{/* Other registered connections may be configured. */}
    }
  }
  throw new Error("TASK_EXECUTION_UNAVAILABLE");
}
export function canStartAgentTask(userId:string){try{selectAgentTaskBackend(userId);return true;}catch{return false;}}
