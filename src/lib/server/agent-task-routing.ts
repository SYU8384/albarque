import {openCodeTenant} from "./opencode-executor";
import {modelReadiness} from "./ai-capabilities";
type ExecutionEnv={ALBARQUE_DESKTOP?:string;ALBARQUE_OPENCODE_TENANTS?:string;ALBARQUE_RUNTIME_URL?:string;ALBARQUE_RUNTIME_TOKEN?:string};
/**
 * Execution policy is server-owned. A configured tenant profile handles background work;
 * everything else runs native, where AI readiness says whether a model is reachable.
 */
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
  return "native";
}
/** Whether a background task could start now: a tenant executor, or a native model that is ready. */
export async function canStartAgentTask(userId:string){
  let backend:"native"|"opencode";
  try{backend=selectAgentTaskBackend(userId);}catch{return false;}
  return backend==="opencode"||await modelReadiness("chat").then(reason=>reason==="ready",()=>false);
}
