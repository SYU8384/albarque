import { describe,expect,it } from "vitest";
import { validateEmailTriageRuntimeSettings } from "./email-triage-runtime-settings";
const worker={id:"custom-connection-worker",displayName:"Research model",provider:"installed-provider",model:"installed-provider/model-x",rateLimitScope:"shared-account",enabled:true,batchSize:20,concurrency:4,trafficShare:100,maxConcurrency:6};
describe("registry worker settings",()=>{
 it("supports arbitrary installed connections and model identities",()=>{expect(validateEmailTriageRuntimeSettings({workers:[worker]}).workers[0]).toEqual(worker);});
 it("enforces the configured connection concurrency ceiling",()=>{expect(()=>validateEmailTriageRuntimeSettings({workers:[{...worker,concurrency:7}]})).toThrow(/limit/);});
 it("enforces batch and traffic limits",()=>{expect(()=>validateEmailTriageRuntimeSettings({workers:[{...worker,batchSize:2}]})).toThrow(/limit/);expect(()=>validateEmailTriageRuntimeSettings({workers:[{...worker,trafficShare:90}]})).toThrow(/total 100/);});
 it("allows an intentional full pause without inventing an enabled provider",()=>{expect(validateEmailTriageRuntimeSettings({workers:[{...worker,enabled:false}]}).workers[0].enabled).toBe(false);});
 it("rejects duplicate durable worker identities",()=>{expect(()=>validateEmailTriageRuntimeSettings({workers:[worker,worker]})).toThrow(/Duplicate/);});
});

it("permits zero-share fallback and draining workers while keeping the traffic total",()=>{
 expect(validateEmailTriageRuntimeSettings({workers:[worker,{...worker,id:"draining",trafficShare:0}]}).workers[1].enabled).toBe(true);
});
