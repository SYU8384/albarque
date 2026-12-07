import { expect, it } from "vitest";
import { automaticInferenceContext, stableHash } from "./automatic-inference";
import type { AgentRequestPayload } from "@/lib/types";
it("uses a retry-stable identity independent of sessions and workspace delivery metadata",()=>{
 const first={mode:"triage_email_event",userMessage:"classify",inboundEmailEvent:{id:"mail",textBody:"source"},conversationId:"attempt-1",activeSessionId:"lease-1",workspaceSnapshot:{generatedAt:"now"}} as unknown as AgentRequestPayload;
 const second={...first,conversationId:"attempt-2",activeSessionId:"lease-2",workspaceSnapshot:{generatedAt:"later"}} as unknown as AgentRequestPayload;
 expect(automaticInferenceContext(first,undefined)).toEqual(automaticInferenceContext(second,undefined));
 expect(automaticInferenceContext({...second,userMessage:"changed"},undefined)).not.toEqual(automaticInferenceContext(first,undefined));
});
it("keeps explicit stable source revisions across correction prompts",()=>{
 const p={mode:"manage_memory"} as AgentRequestPayload;
 const automaticInference={source:"memory_contacts",key:"entry:revision"};
 expect(automaticInferenceContext(p,{automaticInference,backgroundPrompt:"first"})).toEqual(automaticInferenceContext(p,{automaticInference,backgroundPrompt:"correction"}));
});
it("does not impose an automatic workflow pause on explicit manual turns",()=>{
 expect(automaticInferenceContext({mode:"chat"} as AgentRequestPayload,undefined)).toBeUndefined();
 expect(automaticInferenceContext({mode:"manage_memory"} as AgentRequestPayload,{automaticInference:false,backgroundPrompt:"answer"})).toBeUndefined();
});
it("canonicalizes object keys and preserves meaningful source changes",()=>{
 expect(stableHash({b:2,a:1})).toBe(stableHash({a:1,b:2}));
 expect(stableHash({a:1})).not.toBe(stableHash({a:2}));
});
