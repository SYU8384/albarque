import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({source:vi.fn(),settings:vi.fn(),scheme:vi.fn(),wording:vi.fn(),allowed:vi.fn(),provider:vi.fn(),supersede:vi.fn()}));
vi.mock("./connected-update-source",()=>({connectedSettings:m.settings,getConnectedUpdateSource:m.source,
 documentSource:(source:any)=>({type:"calendar",id:source.id,version:source.version,title:source.document.title,body:JSON.stringify(source.document),links:[]}),
 updateData:async(query:any)=>{const result=await query;if(result.error)throw new Error(result.error.message);return result.data;}}));
vi.mock("./calendar-scheme-store",async original=>({...await original<typeof import("./calendar-scheme-store")>(),loadCalendarScheme:m.scheme}));
vi.mock("./calendar-update-wording",()=>({calendarUpdateWording:m.wording}));
vi.mock("./ai-capabilities",()=>({canRunAiJob:m.allowed}));
vi.mock("./google-calendar",()=>({listGoogleCalendarEvents:m.provider}));
vi.mock("./review-store",()=>({supersedeMatchedTravelReviewPackets:m.supersede}));
import {scanCalendarConsistency,finishCalendarConsistency} from "./updates-calendar-consistency";
import {calendarSchemePreset} from "@/lib/calendar-scheme";
import {defaultUpdatesPreferences} from "@/lib/updates-policy";
const s:any={user_id:"owner",paused:false,locale:"en",time_zone:"Asia/Tokyo",connected_preferences:defaultUpdatesPreferences};
beforeEach(()=>{vi.clearAllMocks();vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-08T00:00:00Z"));m.settings.mockResolvedValue(s);m.allowed.mockResolvedValue(true);m.provider.mockResolvedValue({connected:false,events:[]});
 m.scheme.mockResolvedValue({scheme:calendarSchemePreset("simple"),version:"scheme-v1",legacyVersion:null,source:"saved"});
 m.wording.mockImplementation(async(_u,_key,_s,_facts,current)=>{await current();return {summary:"Your concert appears twice.",significance:"One end is estimated.",nextStep:"Compare the entries."};});});
function fixture(){
 const sources=new Map<string,any>([
 ["a",{id:"a",type:"calendar",version:"a-v",document:{title:"Jason Mraz concert",starts_at:"2026-11-10T10:00:00Z",ends_at:"2026-11-10T12:30:00Z",location:"Tokyo Garden Theater",notes:"Estimated finish"}}],
 ["google:b",{id:"google:b",type:"calendar",version:"b-v",document:{title:"Jason Mraz",starts_at:"2026-11-10",ends_at:"2026-11-11",all_day:true,transparency:"transparent",location:"Tokyo Garden Theater",description:"Receipt link",event_type:"fromGmail"}}]]);
 m.source.mockImplementation(async(owner,_type,id)=>owner==="owner"?sources.get(id)??null:null);
 const candidates:any[]=[],filters:any[]=[];
 const workflow={paused_at:null as string|null};
 const db:any={rpc:vi.fn(async()=>({data:"saved",error:null})),from:(table:string)=>{
  let inserted:any;const q:any={};
  for(const method of ["select","eq","gte","lte","order","limit","like","is","not"])q[method]=(...args:any[])=>{filters.push([table,method,...args]);return q;};
  q.upsert=(value:any)=>{inserted=value;return q;};q.update=()=>q;q.maybeSingle=()=>q;
  q.then=(resolve:any)=>{if(inserted)candidates.push(inserted);return Promise.resolve(resolve({error:null,data:
    table==="workspace_calendar_items"?[{id:"a"}]:table==="manager_update_calendar_cache"?[{id:"google:b"}]:
    table==="llm_automatic_workflows"?workflow:[]}));};return q;
 }};
 return {sources,db,candidates,filters,workflow};
}
it("includes informational Gmail/date-only records and queues one owner/version-bound comparison",async()=>{
 const f=fixture();await scanCalendarConsistency(s,f.db);
 expect(f.candidates).toHaveLength(1);const candidate=f.candidates[0];
 expect(candidate.assessment.calendarComparison.events).toHaveLength(2);expect(candidate.assessment.calendarComparison.warnings).toContain("estimated_end");
 await finishCalendarConsistency({...candidate,id:"job",lease_token:"lease",created_at:new Date().toISOString()},f.db);
 expect(f.db.rpc).toHaveBeenCalledWith("om_finish_connected_update",expect.objectContaining({p_token:"lease",p_assessment:expect.objectContaining({situationKey:"duplicate:a|google:b"})}));
 expect(f.filters).toContainEqual(["manager_update_calendar_cache","eq","user_id","owner"]);
 vi.useRealTimers();
});
it("does not infer or publish while automatic work is paused or a source/scheme changed",async()=>{
 const f=fixture();f.workflow.paused_at=new Date().toISOString();await scanCalendarConsistency(s,f.db);expect(f.candidates).toHaveLength(0);
 f.workflow.paused_at=null;await scanCalendarConsistency(s,f.db);const candidate=f.candidates[0];
 f.sources.get("a").version="new";
 await expect(finishCalendarConsistency({...candidate,id:"job",lease_token:"lease",created_at:new Date().toISOString()},f.db)).rejects.toThrow("EVIDENCE_CHANGED");
 expect(f.db.rpc).not.toHaveBeenCalled();expect(m.wording).not.toHaveBeenCalled();
 vi.useRealTimers();
});
it("queues and publishes a standalone color proposal with the saved category and keep choice",async()=>{
 const f=fixture();f.sources.delete("google:b");f.sources.get("a").document.color_id="10";
 await scanCalendarConsistency(s,f.db);
 expect(f.candidates).toHaveLength(1);
 const candidate=f.candidates[0];expect(candidate.assessment.calendarComparison).toMatchObject({kind:"color",suggestedColorId:"3"});
 await finishCalendarConsistency({...candidate,id:"job",lease_token:"lease",created_at:new Date().toISOString()},f.db);
 expect(m.wording).toHaveBeenCalledWith("owner","job",expect.anything(),expect.objectContaining({colorAdvice:expect.stringContaining("keep the existing color")}),expect.any(Function),undefined);
 expect(f.db.rpc).toHaveBeenCalledWith("om_finish_connected_update",expect.objectContaining({p_assessment:expect.objectContaining({reason:"calendar_color",situationKey:"color:a"})}));
 vi.useRealTimers();
});

it("checks a seminar against the built-in scheme for the rollout owner only", async () => {
 vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW_OWNER_ID","owner");
 vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","on");
 try {
  const f=fixture();f.sources.delete("google:b");
  Object.assign(f.sources.get("a").document,{title:"Prescott joint seminar",color_id:"10"});
  m.source.mockImplementation(async (_owner,_type,id)=>f.sources.get(id)??null);
  m.scheme.mockResolvedValue({scheme:calendarSchemePreset("simple"),version:null,legacyVersion:null,source:"default"});
  await scanCalendarConsistency({...s,user_id:"another-owner"},f.db);
  expect(f.candidates).toEqual([]);
  await scanCalendarConsistency(s,f.db);
  expect(f.candidates).toHaveLength(1);
  expect(f.candidates[0].assessment.calendarComparison).toMatchObject({kind:"color",suggestedColorId:"9",matchedKeyword:"seminar"});
 } finally {
  vi.unstubAllEnvs();vi.useRealTimers();
 }
});

it("queues cleanup for the imported stay and a color review for the Gmail copy", async () => {
  const f = fixture();
  f.sources.get("a").document = {
    title: "Stay at Example Beach Hotel", starts_at: "2026-11-10T07:00:00Z", ends_at: "2026-11-16T05:00:00Z",
  };
  const google = f.sources.get("google:b");
  google.document = {
    title: "Stay at Example Beach Hotel", starts_at: "2026-11-10", ends_at: "2026-11-17",
    all_day: true, event_type: "fromGmail",
  };
  m.provider.mockResolvedValue({ connected: true, events: [{
    id: "b", title: google.document.title, startsAt: "2026-11-10", endsAt: "2026-11-17", allDay: true, displayColor: "#0b8043",
  }] });
  await scanCalendarConsistency(s, f.db);
  expect(f.candidates.map(item => item.assessment.calendarComparison.key)).toEqual(
    expect.arrayContaining(["duplicate:a|google:b", "color:google:b"]));
  expect(m.supersede).toHaveBeenCalledWith("owner", expect.arrayContaining([
    expect.objectContaining({ id: "google:b", eventType: "fromGmail" }),
  ]), "Asia/Tokyo", f.db);
});
