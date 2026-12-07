/** Product inference is Luna-only; capacity or provider failures must not change models. */
export const CANONICAL_LLM = {provider:"openai",modelKey:"gpt-6-luna"} as const;
export function isCanonicalLlm(provider:string,modelKey:string){return provider===CANONICAL_LLM.provider&&modelKey===CANONICAL_LLM.modelKey;}
/**
 * Whether routing may use a model. The hosted product uses Luna only. In the
 * desktop app the user chooses their own provider and model (Phase 4f-ii).
 */
export function isRoutableLlm(provider:string,modelKey:string,env:Record<string,string|undefined>=process.env){return env.ALBARQUE_DESKTOP==="1"||isCanonicalLlm(provider,modelKey);}
