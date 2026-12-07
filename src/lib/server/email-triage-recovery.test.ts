// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { automaticRevision } from "./automatic-inference";
import { probeDueTriageRoute } from "./email-triage-recovery";
import { triageRejectionCode } from "../agent-policy";
import type { LlmSnapshot } from "../llm-admin";

const m = vi.hoisted(() => ({rpc:vi.fn(),snapshot:vi.fn(),canRun:vi.fn(),current:vi.fn(),call:vi.fn(),route:vi.fn()}));
vi.mock("./supabase-admin", () => ({createSupabaseAdmin: () => ({rpc:m.rpc})}));
vi.mock("./llm-admin-store", () => ({getLlmSnapshot:m.snapshot}));
vi.mock("./ai-capabilities", () => ({canRunAiJob:m.canRun}));
vi.mock("./email-account-policy", () => ({assertEmailAutomationCurrent:m.current,
  withEmailAutomation:async (_u:unknown,_m:unknown,_c:unknown,_db:unknown,run:()=>Promise<void>) => run()}));
vi.mock("./direct-provider", () => ({resolveDirectConnection:vi.fn(),callDirectModel:m.call}));
vi.mock("./llm-routing", () => ({runWithLlmRouting:m.route}));
const snapshot = {routes:[{workflow:"triage_email_event",model_ids:["assigned"],version:1}],models:[{id:"assigned",connection_id:"connection"}],connections:[{id:"connection",desired_version:1,applied_version:1}]} as unknown as LlmSnapshot;
const claim = {owner_id:"owner", message_id:"mail", model_id:"assigned", pause_stamp:"stamp", token:"lease",
  revision:automaticRevision(snapshot,"triage_email_event")};
beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({data:[claim]});
  m.snapshot.mockResolvedValue(snapshot);
  m.canRun.mockResolvedValue(true);
  m.route.mockImplementation(async options => {
    await options.beforeInference();
    const result = await options.invoke({model:{model_key:"assigned"},connection:{desired_version:1,applied_version:1}});
    if (!result.valid) throw new Error("rejected");
  });
  m.call.mockResolvedValue({toolCalls:[],text:JSON.stringify({emailTriage:{queue:"needs_reply",action:"reply",priority:"high",
    disposition:"inbox",reason:"direct request",summary:"confirmation",suggestedAction:"reply"}})});
});
it("opens one real trial only after the synthetic route check passes", async () => {
  await probeDueTriageRoute();
  expect(m.route).toHaveBeenCalledWith(expect.objectContaining({workflow:"triage_email_event", preferredModel:"assigned", maxInferenceAttempts:1}));
  expect(m.call.mock.calls[0][0].tools).toBeUndefined();
  expect(m.rpc).toHaveBeenCalledWith("om_allow_triage_trial", {p_user:"owner",p_token:"lease",p_pause:"stamp",p_revision:claim.revision});
});
it.each(["outage","invalid","changed route","revoked access"])("keeps the pause after %s", async reason => {
  if (reason==="outage") m.call.mockRejectedValue(new Error("network"));
  if (reason==="invalid") m.call.mockResolvedValue({toolCalls:[],text:"{}"});
  if (reason==="changed route") m.snapshot.mockResolvedValue({...snapshot,routes:[]});
  if (reason==="revoked access") m.canRun.mockResolvedValue(false);
  await expect(probeDueTriageRoute()).rejects.toThrow();
  expect(m.rpc).toHaveBeenCalledTimes(1);
  if (reason==="changed route" || reason==="revoked access") expect(m.call).not.toHaveBeenCalled();
});
it.each([
  ["",true,false,"truncated"], ["private malformed content",false,false,"invalid_json"],
  ["[]",false,false,"invalid_envelope"], ['{"error":"private"}',false,false,"model_reported_error"],
  ["{}",false,false,"missing_email_triage"], ['{"emailTriage":{}}',false,false,"missing_reason"],
  ['{"emailTriage":{"reason":"ok"}}',false,false,"missing_summary"], ["{}",false,true,"missing_assessment"]
] as const)("records the rejection category %s", (content,truncated,valid,code) => {
  expect(triageRejectionCode(content,truncated,valid)).toBe(code);
});
