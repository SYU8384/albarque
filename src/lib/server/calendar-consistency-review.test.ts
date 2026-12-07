import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),patch:vi.fn(),remove:vi.fn(),scheme:vi.fn(),generate:vi.fn(),provider:vi.fn()}));
vi.mock("./calendar-analysis-events",async original=>({...await original<any>(),readAnalysisEvent:m.read,patchAnalysisEvent:m.patch,removeAnalysisEvent:m.remove}));
vi.mock("./calendar-scheme-store",async original=>({...await original<typeof import("./calendar-scheme-store")>(),loadCalendarScheme:m.scheme}));
vi.mock("./calendar-merge-preview",()=>({generateCalendarMergePreview:m.generate}));
vi.mock("./google-calendar",()=>({listGoogleCalendarEvents:m.provider}));
import { calendarConsistencyReview,applyCalendarConsistency,prepareCalendarMerge,applyCalendarColor } from "./calendar-consistency-review";
import { calendarSchemePreset } from "@/lib/calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";
const first:any={id:"a",version:"a-v",title:"Jason Mraz concert",startsAt:"2026-11-10T19:00:00+09:00",endsAt:"2026-11-10T21:30:00+09:00",allDay:false,location:"Tokyo Garden Theater",notes:"Estimated finish",canEdit:true,canDelete:true};
const second:any={...first,id:"b",version:"b-v",title:"Jason Mraz",allDay:true,startsAt:"2026-11-10",endsAt:"2026-11-11",notes:"Original receipt link",reminders:{minutes:30}};
beforeEach(()=>{vi.clearAllMocks();m.scheme.mockResolvedValue({scheme:calendarSchemePreset("simple"),version:"v1",legacyVersion:null,source:"saved"});m.read.mockImplementation(async(owner,id)=>{if(owner!=="owner")throw new Error("foreign");return {...(id==="a"?first:second)};});m.generate.mockImplementation(async(_u,c)=>({title:c.events[0].title,retainedId:c.retainedId,startsAt:c.events[0].startsAt,endsAt:c.events[0].endsAt,allDay:false,location:c.events[0].location,details:[],notes:c.preserveNotes,links:[],reminders:c.events[0].reminders,estimatedEnd:true,removedIds:["b"]}));m.patch.mockResolvedValue(undefined);m.remove.mockResolvedValue(undefined);});
function fixture(){
 m.provider.mockResolvedValue({connected:false,events:[]});
 const ledgers=new Map<string,any>(),writes:any[]=[];
 const finding:any={id:"finding",dismissed_at:null,assessment:{calendarComparison:{events:[first,second]}}};
 const db:any={from:(table:string)=>{
  const filters:any[]=[];let operation="select",value:any,insertOnly=false;
  const q:any={};for(const method of ["select","eq","not","is"])q[method]=(...args:any[])=>{filters.push([method,...args]);return q;};
  q.upsert=(v:any)=>{operation="insert";value=v;return q;};q.maybeSingle=()=>q;q.insert=(v:any)=>{operation="insert";insertOnly=true;value=v;return q;};q.update=(v:any)=>{operation="update";value=v;return q;};
  q.then=(resolve:any)=>{
   const owner=filters.find(f=>f[0]==="eq"&&f[1]==="user_id")?.[2],id=filters.find(f=>f[0]==="eq"&&f[1]==="id")?.[2];
   if(operation==="insert"){if(insertOnly&&ledgers.has(value.id))return Promise.resolve(resolve({data:null,error:{code:"23505"}}));ledgers.set(value.id,{payload:value.payload});writes.push([table,operation,value]);return Promise.resolve(resolve({data:null,error:null}));}
   if(operation==="update"){writes.push([table,operation,value]);if(table==="manager_update_calendar_cache")ledgers.set(id,value);else Object.assign(finding,value);}
   const data=table==="manager_update_findings"?owner==="owner"?finding:null:table==="manager_proactive_settings"?{time_zone:"Asia/Tokyo"}:ledgers.get(id)??null;
   return Promise.resolve(resolve({data,error:null}));
  };return q;
 }};
 m.patch.mockImplementation(async(_owner,event,patch)=>{const previous=m.read.getMockImplementation()!;m.read.mockImplementation(async(owner,id,db)=>id===event.id?{...first,...patch}:previous(owner,id,db));});
 return {db,ledgers,writes,finding};
}
async function approval(f:ReturnType<typeof fixture>){const review=await prepareCalendarMerge("owner","finding","en",f.db);if(!("previewKey" in review))throw new Error("no preview");return {previewKey:review.previewKey,previewRevision:review.previewRevision,action:"apply",revision:review.revision,retainedId:"a",applyColor:false,acknowledgeReminders:true};}
async function colorFixture(){
 const f=fixture();f.finding.assessment.calendarComparison={kind:"color",events:[{...first,colorId:"10"}]};
 m.read.mockResolvedValue({...first,colorId:"10",manualColor:true});
 const review=await calendarConsistencyReview("owner","finding",f.db);
 return {...f,revision:review.revision};
}
it("applies only the freshly reviewed scheme color, preserves notes and never deletes",async()=>{
 const f=await colorFixture();
 expect(await applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).toEqual({status:"color_applied"});
 expect(m.patch).toHaveBeenCalledWith("owner",expect.objectContaining({id:"a"}),{notes:first.notes,colorId:"3",colorOnly:true},f.db);
 expect(m.remove).not.toHaveBeenCalled();
 expect(await applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).toEqual({status:"color_applied"});
 expect(m.patch).toHaveBeenCalledTimes(1);
});
it("keeps the existing color durably without writing the event",async()=>{
 const f=await colorFixture();
 expect(await applyCalendarColor("owner","finding",{action:"keep_color",revision:f.revision},f.db)).toEqual({status:"color_kept"});
 expect(f.finding.dismissal_reason).toBe("manual");expect(m.patch).not.toHaveBeenCalled();
 expect(await calendarConsistencyReview("owner","finding",f.db)).toMatchObject({dismissed:true,resolution:"color_kept"});
});
it("rejects foreign reviews, stale event or scheme revisions, and uneditable writes",async()=>{
 const f=await colorFixture();
 await expect(applyCalendarColor("foreign","finding",{action:"apply_color",revision:f.revision},f.db)).rejects.toThrow("not found");
 m.read.mockResolvedValue({...first,colorId:"10",manualColor:true,version:"changed"});
 await expect(applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).rejects.toThrow("changed");
 m.read.mockResolvedValue({...first,colorId:"10",manualColor:true});
 m.scheme.mockResolvedValue({scheme:calendarSchemePreset("simple"),version:"v2",legacyVersion:null,source:"saved"});
 await expect(applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).rejects.toThrow("changed");
 const blocked=await colorFixture();m.read.mockResolvedValue({...first,colorId:"10",manualColor:true,canEdit:false});
 const latest=await calendarConsistencyReview("owner","finding",blocked.db);
 await expect(applyCalendarColor("owner","finding",{action:"apply_color",revision:latest.revision},blocked.db)).rejects.toMatchObject({status:422});
 expect(m.patch).not.toHaveBeenCalled();
});
it("never repeats a color write after an unknown provider outcome",async()=>{
 const f=await colorFixture();m.patch.mockRejectedValueOnce(new Error("lost provider response"));
 await expect(applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).rejects.toThrow("lost provider response");
 expect(await applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db)).toEqual({status:"unverified"});
 expect(m.patch).toHaveBeenCalledTimes(1);expect(f.finding.dismissed_at).toBeNull();
});
it("allows only one competing decision for a reviewed color revision",async()=>{
 const f=await colorFixture();let finish!:()=>void;
 m.patch.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
 const applying=applyCalendarColor("owner","finding",{action:"apply_color",revision:f.revision},f.db);
 await vi.waitFor(()=>expect(m.patch).toHaveBeenCalled());
 await expect(applyCalendarColor("owner","finding",{action:"keep_color",revision:f.revision},f.db)).rejects.toThrow("already has a decision");
 finish();expect(await applying).toEqual({status:"color_applied"});expect(m.patch).toHaveBeenCalledTimes(1);
});
it("checks effective Google colors and preserves private labels through a manual calendar handoff",async()=>{
 const f=fixture(),event={...first,id:"google:event",colorId:"10"};
 f.finding.assessment.calendarComparison={kind:"color",events:[event]};m.read.mockResolvedValue(event);
 m.provider.mockResolvedValue({connected:true,eventColors:DEFAULT_GOOGLE_EVENT_COLORS,events:[{id:"event",displayColor:"#d50000",privateLabelId:"private",htmlLink:"https://calendar.google.com/calendar/r/event"}]});
 const review=await calendarConsistencyReview("owner","finding",f.db);
 expect(review.comparison.events[0]).toMatchObject({canEdit:false,privateLabelId:"private",displayColor:"#d50000"});
 await expect(applyCalendarColor("owner","finding",{action:"apply_color",revision:review.revision},f.db)).rejects.toMatchObject({status:422});
 expect(await applyCalendarColor("owner","finding",{action:"keep_color",revision:review.revision},f.db)).toEqual({status:"color_kept"});
 expect(m.patch).not.toHaveBeenCalled();
});
it("applies a matching Google label to a genuine Graphite-to-Blueberry mismatch", async () => {
 const f = fixture(), event = {...first,id:"google:classes",title:"Classes held — Labor Thanksgiving Day",colorId:"8",canEdit:false,canEditColor:true};
 f.finding.assessment.calendarComparison = {kind:"color",events:[event]};
 m.read.mockResolvedValue(event);
 m.provider.mockResolvedValue({
  connected:true,eventColors:DEFAULT_GOOGLE_EVENT_COLORS.map(color => color.id === "9" ? {...color,background:"#5484ed"} : color),labelAssignmentsVerified:true,
  events:[{id:"classes",displayColor:"#616161",privateLabelId:"graphite"}],
  eventLabels:[
   {id:"custom",name:"Lab work",backgroundColor:"#3f51b5"},
   {id:"blueberry",backgroundColor:"#3f51b5"},
  ],
 });
 const review = await calendarConsistencyReview("owner","finding",f.db);
 expect(review.comparison).toMatchObject({suggestedColorId:"9",suggestedColor:"#3f51b5",suggestedGoogleLabelId:"blueberry",events:[{canEdit:true}]});
 expect(await applyCalendarColor("owner","finding",{action:"apply_color",revision:review.revision},f.db)).toEqual({status:"color_applied"});
 expect(m.patch).toHaveBeenCalledWith("owner",expect.objectContaining({id:"google:classes"}),{
  notes:event.notes,colorId:"9",colorOnly:true,labelId:"blueberry",
 },f.db);
});
it("resolves an existing proposal when the Google event already uses Tomato without writing", async () => {
  const f = fixture(), event = { ...first, id: "google:dentist", title: "Dentist", colorId: undefined };
  f.finding.assessment.calendarComparison = { kind: "color", events: [event], suggestedColorId: "11" };
  m.read.mockResolvedValue(event);
  const eventColors = DEFAULT_GOOGLE_EVENT_COLORS.map(color => color.id === "11" ? { ...color, background: "#dc2127" } : color);
  m.provider.mockResolvedValue({ connected: true, eventColors, events: [{ id: "dentist", displayColor: "#d50000", privateLabelId: "personal" }] });
  expect(await calendarConsistencyReview("owner", "finding", f.db)).toMatchObject({
    dismissed: true, resolution: "color_no_change", revision: "",
  });
  await expect(applyCalendarColor("owner", "finding", { action: "apply_color", revision: "f".repeat(64) }, f.db)).rejects.toThrow("changed");
  expect(f.writes).toEqual([]);
  expect(m.patch).not.toHaveBeenCalled();
});
it("does not approve Google colors when current provider evidence is unavailable",async()=>{
 const f=fixture();f.finding.assessment.calendarComparison={kind:"color",events:[{...first,id:"google:event",colorId:"10"}]};m.read.mockResolvedValue({...first,id:"google:event",colorId:"10"});
 await expect(calendarConsistencyReview("owner","finding",f.db)).rejects.toMatchObject({status:502});expect(m.patch).not.toHaveBeenCalled();
});
it("preserves and verifies the retained event before any removal and records a replay-safe result",async()=>{
 const f=fixture(),input=await approval(f);
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"completed",removedIds:["b"]});
 expect(m.patch.mock.invocationCallOrder[0]).toBeLessThan(m.remove.mock.invocationCallOrder[0]);
 expect(m.patch.mock.calls[0][2]).toMatchObject({notes:"Estimated finish\n\nOriginal receipt link",title:first.title});
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"completed"});
 expect(m.patch).toHaveBeenCalledTimes(1);expect(m.remove).toHaveBeenCalledTimes(1);
});
it("never deletes when preservation fails or has an unknown provider outcome",async()=>{
 const f=fixture(),input=await approval(f);m.patch.mockRejectedValue(new Error("lost response"));
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"unverified",removedIds:[]});
 expect(m.remove).not.toHaveBeenCalled();
 await applyCalendarConsistency("owner","finding",input,f.db);expect(m.patch).toHaveBeenCalledTimes(1);
});
it("reports partial completion without reissuing a failed or unknown deletion",async()=>{
 const f=fixture(),input=await approval(f);m.remove.mockRejectedValue(new Error("lost response"));
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"partial",removedIds:[]});
 await applyCalendarConsistency("owner","finding",input,f.db);expect(m.remove).toHaveBeenCalledTimes(1);
});
it("rejects stale revisions, arbitrary targets and unacknowledged reminder changes",async()=>{
 const f=fixture(),input=await approval(f);
 await expect(applyCalendarConsistency("owner","finding",{...input,revision:"a".repeat(64)},f.db)).rejects.toThrow("changed");
 await expect(applyCalendarConsistency("owner","finding",{...input,retainedId:"foreign"},f.db)).rejects.toThrow("Choose");
 await expect(applyCalendarConsistency("owner","finding",{...input,acknowledgeReminders:false},f.db)).rejects.toThrow("reminders");
 expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("keeps a manual keep-both decision durable and denies foreign findings",async()=>{
 const f=fixture();
 await expect(calendarConsistencyReview("foreign","finding",f.db)).rejects.toThrow("not found");
 expect(await applyCalendarConsistency("owner","finding",{action:"keep_both"},f.db)).toEqual({status:"kept_both"});
 expect(f.finding.dismissal_reason).toBe("manual");expect(m.patch).not.toHaveBeenCalled();
});

it("refuses any unpreviewed color write and preserves private Google labels",async()=>{
 const f=fixture();m.read.mockImplementation(async(_owner,id)=>({...id==="a"?first:second,...(id==="a"?{privateLabelId:"private-label"}:{})}));
 const input=await approval(f);
 await expect(applyCalendarConsistency("owner","finding",{...input,applyColor:true},f.db)).rejects.toMatchObject({status:400});
 expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("prepares and caches the exact preview without writing either event",async()=>{
 const f=fixture(),review=await prepareCalendarMerge("owner","finding","en",f.db);
 expect(review).toHaveProperty("preview.notes","Estimated finish\n\nOriginal receipt link");
 await prepareCalendarMerge("owner","finding","en",f.db);
 expect(m.generate).toHaveBeenCalledTimes(1);expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("rejects confirmation without a prepared preview or with a changed preview",async()=>{
 const f=fixture(),input=await approval(f);
 await expect(applyCalendarConsistency("owner","finding",{...input,previewKey:undefined},f.db)).rejects.toThrow("Review");
 await expect(applyCalendarConsistency("owner","finding",{...input,previewRevision:"f".repeat(64)},f.db)).rejects.toThrow("Prepare");
 expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("does not remove the copy when saved title or reminders differ from the accepted preview",async()=>{
 const f=fixture(),input=await approval(f);m.patch.mockImplementation(async()=>{m.read.mockImplementation(async(_u,id)=>({...id==="a"?first:second,title:"Concurrent edit"}));});
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"partial",removedIds:[]});expect(m.remove).not.toHaveBeenCalled();
});
it("discards a generated draft when the source changes during preparation",async()=>{
 const f=fixture(),generate=m.generate.getMockImplementation()!;
 m.generate.mockImplementationOnce(async(...args)=>{const result=await generate(...args);m.read.mockImplementation(async(_u,id)=>({...id==="a"?first:second,version:"changed-source"}));return result;});
 await expect(prepareCalendarMerge("owner","finding","en",f.db)).rejects.toThrow("changed");
 expect(f.ledgers.size).toBe(0);expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("blocks cleanup when the prepared preview contains conflicting seating",async()=>{
 const f=fixture(),generate=m.generate.getMockImplementation()!;m.generate.mockImplementationOnce(async(...args)=>({...await generate(...args),conflictingSeating:true}));
 const input=await approval(f);await expect(applyCalendarConsistency("owner","finding",input,f.db)).rejects.toMatchObject({status:422});expect(m.patch).not.toHaveBeenCalled();expect(m.remove).not.toHaveBeenCalled();
});
it("keeps approval valid after JSONB reorders the cached preview keys",async()=>{
 const f=fixture(),input=await approval(f),record=f.ledgers.get(input.previewKey);
 const reverse=(value:any):any=>Array.isArray(value)?value.map(reverse):value&&typeof value==="object"?Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reverse(v)])):value;
 f.ledgers.set(input.previewKey,reverse(record));
 expect(await applyCalendarConsistency("owner","finding",input,f.db)).toMatchObject({status:"completed"});
});
