import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({resolve:vi.fn(),run:vi.fn(),usage:vi.fn()}));
vi.mock("./agent-invocation",()=>({resolveAgentInvocation:m.resolve}));
vi.mock("./agent-usage",()=>({recordAgentUsageEvent:m.usage}));
import {parseCalendarMergeDraft,generateCalendarMergePreview} from "./calendar-merge-preview";
import {readUpdatesAssessmentOutput} from "@/lib/updates-assessment-output";
const events:any[]=[{id:"google:timed",title:"Jason Mraz concert",startsAt:"2026-11-10T19:00:00+09:00",endsAt:"2026-11-10T21:30:00+09:00",allDay:false,notes:"Section: SS Reserve\nOrder #: 123456\nDelivery arriving Nov 9.\n2.5-hour block — estimated finish.",location:"Tokyo Garden Theater",reminders:{useDefault:true}},{id:"all-day",title:"Jason Mraz",allDay:true,notes:"Use the official Google Calendar app. Original email: https://mail.google.com/mail/u/0/#all/ticket",reminders:{minutes:30}}];
const comparison:any={events,retainedId:"google:timed"};
const draft={decision:"surface",title:"Jason Mraz",details:[{kind:"seat",text:"SS Reserve",sourceId:"google:timed",quote:"Section: SS Reserve"},{kind:"reference",text:"Order #: 123456",sourceId:"google:timed",quote:"Order #: 123456"}]};
beforeEach(()=>{vi.clearAllMocks();m.resolve.mockResolvedValue({workspace:{bootstrapAnswers:{}},run:m.run});m.run.mockImplementation(async(_p,o)=>{const response=readUpdatesAssessmentOutput(JSON.stringify(draft))!;expect(o.validateResponse(response)).toBe(true);return response;});});
it("extracts sourced useful details rather than concatenating stale and boilerplate notes",async()=>{
 const current=vi.fn(async()=>{}),preview=await generateCalendarMergePreview("owner",comparison,"revision","ja",current);
 expect(preview).toMatchObject({title:"Jason Mraz",retainedId:"google:timed",startsAt:events[0].startsAt,estimatedEnd:true,removedIds:["all-day"],reminders:{useDefault:false,overrides:[{method:"popup",minutes:30}]}});
 expect(preview.notes).toContain("SS Reserve");expect(preview.notes).toContain("Order #: 123456");expect(preview.notes).toContain("https://mail.google.com");expect(preview.notes).not.toMatch(/Delivery|official Google|2.5-hour/);expect(preview.conflictingSeating).toBe(false);
 expect(m.run.mock.calls[0][1]).toMatchObject({disableTools:true,updatesAssessment:true,automaticInference:{source:"calendar_merge_preview"}});
 expect(current).toHaveBeenCalledTimes(2);
});
it("rejects invented values, quotes from another source, arbitrary titles and executable fields",()=>{
 for(const value of [{...draft,title:"Free backstage pass"},{...draft,details:[{...draft.details[0],text:"VIP"}]},{...draft,details:[{...draft.details[0],sourceId:"all-day"}]},{...draft,details:[{...draft.details[0],quote:"Section: VIP"}]},{...draft,toolCalls:[]},{...draft,decision:"skip"}])expect(parseCalendarMergeDraft(JSON.stringify(value),comparison)).toBeUndefined();
 expect(parseCalendarMergeDraft(JSON.stringify({...draft,details:[]}),comparison)).toEqual({title:"Jason Mraz",details:[]});
});
it("fails closed on unavailable extraction or changed source evidence",async()=>{
 m.run.mockResolvedValueOnce({error:"unavailable",reply:""});await expect(generateCalendarMergePreview("owner",comparison,"revision","en",async()=>{})).rejects.toMatchObject({status:503});
 const current=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("stale"));await expect(generateCalendarMergePreview("owner",comparison,"revision","en",current)).rejects.toThrow("stale");
});