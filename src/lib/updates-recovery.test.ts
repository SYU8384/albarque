import {expect,it} from "vitest";
import {updatesRecovery} from "./updates-recovery";
const now=Date.parse("2026-11-02T01:00:00Z");
it("defers availability failures without spending queue retries or changing inference identity",()=>{
 const r=updatesRecovery("LLM_BLOCKED: connection_resolution_unavailable",2,"2026-11-02T00:00:00Z",now);
 expect(r).toMatchObject({terminal:false,deferred:true,attempts:1,runAfter:"2026-11-02T01:15:00.000Z"});
});
it("waits for a missing runtime before inference, for up to one day, without spending retries",()=>{
 expect(updatesRecovery("LLM_BLOCKED: runtime_setup_required",3,"2026-11-02T00:00:00Z",now)).toMatchObject({terminal:false,deferred:true,attempts:2});
 expect(updatesRecovery("LLM_BLOCKED: runtime_setup_required",1,"2026-11-01T00:00:00Z",now)).toMatchObject({terminal:true,deferred:false});
});
it.each(["LLM_BLOCKED: automatic_exhausted","LLM_UNCERTAIN: unreachable"])("never silently resets or replays %s",message=>{
 expect(updatesRecovery(message,2,undefined,now)).toMatchObject({terminal:true,deferred:false,attempts:2});
});
it("bounds infrastructure deferral to one day and keeps invalid assessments in the ordinary finite budget",()=>{
 expect(updatesRecovery("LLM_BLOCKED: no_compatible_model",1,"2026-11-01T00:00:00Z",now)).toMatchObject({terminal:true,deferred:false});
 expect(updatesRecovery("LLM_BLOCKED: assessment_validation_failed",4,undefined,now)).toMatchObject({terminal:true,deferred:false});
});

it.each(["LLM_BLOCKED: unreachable","LLM_BLOCKED: usage_recording_unavailable","LLM_BLOCKED: automatic_settlement_unconfirmed","LLM_BLOCKED: future_unknown"])("does not refund ambiguous or post-inference failure %s",message=>{expect(updatesRecovery(message,2,"2026-11-02T01:00:00Z",Date.parse("2026-11-02T02:00:00Z"))).toMatchObject({deferred:false,attempts:2,terminal:false});});
