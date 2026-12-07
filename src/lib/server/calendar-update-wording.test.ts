import { beforeEach,expect,it,vi } from "vitest";
const m=vi.hoisted(()=>({resolve:vi.fn(),usage:vi.fn(),run:vi.fn()}));
vi.mock("./agent-invocation",()=>({resolveAgentInvocation:m.resolve}));
vi.mock("./agent-usage",()=>({recordAgentUsageEvent:m.usage}));
import { readUpdatesAssessmentOutput } from "@/lib/updates-assessment-output";
import { calendarUpdateWording } from "./calendar-update-wording";
import { defaultUpdatesPreferences } from "@/lib/updates-policy";
const settings:any={locale:"en",connected_preferences:defaultUpdatesPreferences};
beforeEach(()=>{vi.clearAllMocks();m.resolve.mockResolvedValue({workspace:{bootstrapAnswers:{voicePreset:"warm_friend",voiceInstructions:"Keep it relaxed and never call me boss."}},run:m.run});m.run.mockResolvedValue({reply:JSON.stringify({decision:"surface",summary:"Your concert appears twice.",significance:"The finish is an estimate.",nextStep:"I can help you compare the entries."})});});
it("uses the saved personality, custom wording, selected language and evidence-only tool-free execution",async()=>{
 const current=vi.fn(async()=>{});
 const result=await calendarUpdateWording("owner","key",settings,{endEstimated:true},current);
 expect(result.summary).toContain("twice");const options=m.run.mock.calls[0][1];
 expect(options.backgroundPrompt).toContain("friendly, conversational");expect(options.backgroundPrompt).toContain("never call me boss");
 expect(options.backgroundPrompt).toContain("delete an extra copy, revise conflicting details, or combine useful notes");
 expect(options).toMatchObject({disableTools:true,maxInferenceAttempts:2,updatesAssessment:true,reasoningEffort:"low"});
 expect(options.jsonSchema?.name).toBe("calendar_update_wording");
 expect(current).toHaveBeenCalledTimes(2);expect(m.usage).toHaveBeenCalledWith(expect.objectContaining({userId:"owner"}));
 expect(options.validateResponse({reply:'{"summary":"invented","significance":"","nextStep":"","command":"delete"}'})).toBe(false);
});
it("refuses publication after evidence changes during wording",async()=>{
 const current=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("changed"));
 await expect(calendarUpdateWording("owner","key",settings,{},current)).rejects.toThrow("changed");
});
it("uses designated language and fails closed when wording is unavailable",async()=>{
 m.run.mockResolvedValue({error:"unavailable",reply:""});
 await expect(calendarUpdateWording("owner","key",{...settings,connected_preferences:{...defaultUpdatesPreferences,languageMode:"designated",language:"ja"}},{},async()=>{})).rejects.toThrow("UNAVAILABLE");
 expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("Japanese");
});

it("uses the inert Updates runtime contract for calendar wording",async()=>{
 m.run.mockImplementationOnce(async(_payload,options)=>{
  const direct=readUpdatesAssessmentOutput(JSON.stringify({decision:"surface",summary:"Your concert appears twice.",significance:"One copy is date-only.",nextStep:"Compare the entries before removing a copy."}));
  expect(options.backgroundPrompt).toContain('"decision":"surface"');
  expect(direct).toBeDefined();expect(options.validateResponse(direct)).toBe(true);
  expect(options.validateResponse({reply:JSON.stringify({decision:"skip",summary:"Your concert appears twice.",significance:"",nextStep:""})})).toBe(false);
  return direct;
 });
 const result=await calendarUpdateWording("owner","key",settings,{},async()=>{});
 expect(result).toEqual({summary:"Your concert appears twice.",significance:"One copy is date-only.",nextStep:"Compare the entries before removing a copy."});
});