vi.mock("./calendar-scheme-store",async()=>({loadCalendarScheme:async()=>({scheme:(await import("@/lib/calendar-scheme")).calendarSchemePreset("simple"),version:null,legacyVersion:null,source:"default"})}));
vi.mock("./calendar-update-wording",()=>({calendarUpdateWording:async(_user:string,_key:string,_settings:unknown,facts:any,current:()=>Promise<void>)=>{await current();return facts.baseline;}}));
import {afterEach,beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({source:vi.fn(),settings:vi.fn(),allowed:vi.fn(),route:vi.fn(),current:vi.fn()}));
vi.mock("./connected-update-source",()=>({
 getConnectedUpdateSource:m.source,connectedSettings:m.settings,
 documentSource:(s:any)=>({type:s.type,id:s.id,version:s.version,title:s.document.title??s.document.subject,body:JSON.stringify(s.document),links:[]}),
 updateData:async(q:any)=>{const r=await q;if(r.error)throw new Error(r.error.message);return r.data;}
}));
vi.mock("./ai-capabilities",()=>({ aiTemporarilyUnavailable: async () => false,canRunAiJob:m.allowed}));
vi.mock("./updates-routes",()=>({updateRouteEstimate:m.route}));
vi.mock("./email-evidence",async original=>({...await original<any>(),evidencePacketCurrent:m.current}));
import {scanScheduleUpdates,finishScheduleCandidate} from "./updates-schedule";
import {defaultUpdatesPreferences} from "@/lib/updates-policy";
const now=new Date("2026-11-03T12:00:00Z");
const settings:any={user_id:"owner",paused:false,time_zone:"Asia/Tokyo",locale:"en",connected_preferences:{...defaultUpdatesPreferences,sources:["calendar"]}};
const source=(id:string,start="2026-11-04T06:00:00Z",end="2026-11-04T07:00:00Z")=>({type:"calendar",id,version:"v-"+id,document:{title:id,starts_at:start,ends_at:end,all_day:false,location:"",status:"confirmed"}});
beforeEach(()=>{vi.clearAllMocks();vi.useFakeTimers();vi.setSystemTime(now);vi.stubEnv("ALBARQUE_CONNECTED_UPDATES","on");m.settings.mockResolvedValue(settings);m.allowed.mockResolvedValue(true);m.route.mockResolvedValue(undefined);m.current.mockResolvedValue(true);});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
function fixture(){
 const records=new Map<string,any>([["a",source("a")],["b",source("b","2026-11-04T06:15:00Z","2026-11-04T07:15:00Z")]]);
 const workspaceSettings = {bootstrap_answers: {voicePreset: "calm_operator"}};
 const workflow:{paused_at:string|null}={paused_at:null},mail:{rows:any[];snapshot:any}={rows:[],snapshot:null};
 const active:any[]=[],candidates=new Map<string,any>(),writes:any[]=[],filters:any[]=[];
 m.source.mockImplementation(async(user:string,_type:string,id:string)=>user==="owner"?records.get(id)??null:null);
 const db:any={rpc:vi.fn(async(name:string,args:any)=>({data:name==="om_finish_connected_update"?"saved":name==="om_updates_email_thread_state"?mail.snapshot:null,error:null})),from:(table:string)=>{
  let values:any,op="select";const constraints:any[]=[];
  const q:any={};
  for(const method of ["select","eq","is","not","contains","gt","gte","lte","like","order","limit","in"])q[method]=(...args:any[])=>{constraints.push([method,...args]);filters.push([table,method,...args]);return q;};
  q.maybeSingle=()=>q;
  q.upsert=(v:any)=>{values=v;op="upsert";return q;};q.update=(v:any)=>{values=v;op="update";return q;};
  q.then=(resolve:any)=>{
   if(op==="upsert"){candidates.set(values.temporal_key,values);writes.push({table,op,values});}
   if(op==="update"){writes.push({table,op,values,constraints});const id=constraints.find(c=>c[0]==="eq"&&c[1]==="id")?.[2];const row=active.find(r=>r.id===id);if(row)Object.assign(row,values);}
   const data=op!=="select"?[]:table==="manager_update_findings"?active.filter(row=>constraints.some(c=>c[0]==="not"&&c[1]==="dismissed_at")?row.dismissed_at:!row.dismissed_at):table==="workspace_calendar_items"?[...records.values()].filter(s=>s.type==="calendar").map(s=>({id:s.id})):table==="email_messages"?mail.rows:table==="llm_automatic_workflows"?workflow:table==="workspace_settings"?workspaceSettings: [];
   return Promise.resolve(resolve({data,error:null}));
  };return q;
 }};
 return {db,records,active,candidates,writes,filters,workflow,mail,workspaceSettings};
}
it("publishes a source-fenced warning once, then resolves it after rescheduling",async()=>{
 const f=fixture();await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(1);
 const stored=[...f.candidates.values()][0];
 await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 const args=f.db.rpc.mock.calls.find(([name]:any[])=>name==="om_finish_connected_update")![1];
 expect(args).toMatchObject({p_id:"candidate",p_token:"lease",p_shadow:false,p_assessment:{scheduleRisk:true,urgent:true,reason:"schedule_risk",importance:{category:"commitment"}}});
 expect(args.p_assessment.summary).toContain("overlaps by 45 minutes");expect(args.p_sources.map((s:any)=>s.id)).toEqual(["a","b"]);
 f.active.push({id:"finding",assessment:args.p_assessment,sources:args.p_sources});
 await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(1);
 f.records.set("b",{...source("b","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z"),version:"changed"});
 await scanScheduleUpdates(settings,f.db,now);expect(f.active[0]).toMatchObject({dismissal_reason:"stale"});
 expect(f.filters).toContainEqual(["manager_update_findings","eq","user_id","owner"]);
 expect(m.source.mock.calls.every(([user])=>user==="owner")).toBe(true);
});
it("cannot publish when a supporting event changed or was removed after scanning",async()=>{
 const f=fixture();await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];f.records.delete("b");
 await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 expect(f.db.rpc).not.toHaveBeenCalledWith("om_finish_connected_update",expect.anything());
 expect(f.writes).toContainEqual(expect.objectContaining({table:"manager_update_candidates",values:expect.objectContaining({last_error:"source_changed"})}));
});
it("does not treat declined or transparent events as commitments",async()=>{
 const f=fixture();f.records.get("b")!.document={...f.records.get("b")!.document,response_status:"declined"} as any;
 await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(0);
});
it("keeps provider uncertainty explicit and uses only returned route durations",async()=>{
 const f=fixture();f.records.set("b",source("b","2026-11-04T07:20:00Z","2026-11-04T08:00:00Z"));
 f.records.get("a")!.document.location="Tokyo Station";f.records.get("b")!.document.location="Hollin University";
 await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(0);
 m.route.mockResolvedValue({minutes:40,mode:"TRANSIT",provider:"Google Routes",checkedAt:now.toISOString()});
 await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];
 await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 const args=f.db.rpc.mock.calls.find(([name]:any[])=>name==="om_finish_connected_update")![1];expect(args.p_assessment.summary).toContain("20 minutes available");expect(args.p_assessment.summary).toContain("estimates 40 minutes");expect(args.p_assessment.summary).toContain("estimate may change");
});
it("uses shadow publication and never publishes after automatic access is revoked",async()=>{
 const f=fixture();await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES","shadow");await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 expect(f.db.rpc).toHaveBeenCalledWith("om_finish_connected_update",expect.objectContaining({p_shadow:true}));
 f.db.rpc.mockClear();m.allowed.mockResolvedValue(false);await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);expect(f.db.rpc).not.toHaveBeenCalled();
});

it("defers deterministic work while the existing automatic workflow is paused",async()=>{
 const f=fixture();f.workflow.paused_at=now.toISOString();
 await expect(scanScheduleUpdates(settings,f.db,now)).rejects.toThrow("LLM_BLOCKED: automatic_paused");
 expect(f.candidates.size).toBe(0);expect(m.route).not.toHaveBeenCalled();
});
it("keeps invitations out of new warnings and rejects queued legacy warnings",async()=>{
 const f=fixture();f.records.delete("b");
 const document={subject:"Chat Club",text_body:"2026-11-04 15:15–16:15",received_at:"2026-11-01T00:00:00Z",direction:"incoming"};
 f.records.set("m",{type:"email",id:"m",version:"email-v",document});
 f.mail.rows=[{id:"m",...document}];
 f.mail.snapshot={states:[{accountKey:"account",threadKey:"thread",incoming:{id:"m",version:"raw-v",accountRevision:1},outgoing:null}],sources:[{id:"m",sender:"Club",subject:document.subject,text_body:document.text_body,received_at:document.received_at,direction:"incoming",source_version:"raw-v",account_revision:1,account_key:"account",thread_key:"thread"}]};
 const s={...settings,connected_preferences:{...defaultUpdatesPreferences,sources:["calendar","email"]}};
 m.settings.mockResolvedValue(s);
 await scanScheduleUpdates(s,f.db,now);
 expect(f.candidates.size).toBe(0);
 expect(m.route).not.toHaveBeenCalled();
 const legacy = {
  scheduleRisk: true,
  scheduleRisks: [{ kind:"overlap", minutes:45,
   first:{type:"calendar",id:"a",version:"v",title:"Confirmed session",startsAt:"2026-11-04T06:00:00Z",endsAt:"2026-11-04T07:00:00Z",location:"",tentative:false},
   second:{type:"email",id:"m",version:"email-v",title:"Club invitation",startsAt:"2026-11-04T06:15:00Z",endsAt:"2026-11-04T07:15:00Z",location:"",tentative:true},
  }],
 };
 await finishScheduleCandidate({assessment:legacy,user_id:s.user_id,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 expect(f.db.rpc).not.toHaveBeenCalledWith("om_finish_connected_update",expect.anything());
});

it("does not report a local event and its exact Google mirror as two appointments",async()=>{
 const f=fixture();f.records.delete("b");f.records.get("a").document.external_event_id="mirror";
 f.records.set("google:mirror",source("google:mirror"));
 await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(0);
});
it("changes the schedule warning's next step using the saved tone while retaining its facts", async () => {
 const f = fixture();
 f.workspaceSettings.bootstrap_answers.voicePreset = "warm_friend";
 await scanScheduleUpdates(settings, f.db, now);
 const stored = [...f.candidates.values()][0];
 await finishScheduleCandidate({...stored,id:"candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 const [, args] = f.db.rpc.mock.calls.find(([name]:string[])=>name==="om_finish_connected_update");
 expect(args.p_assessment.summary).toContain("overlaps by 45 minutes");
 expect(args.p_assessment.nextStep).toContain("Take a moment");
 expect(f.filters).toContainEqual(["workspace_settings", "eq", "user_id", "owner"]);
});

function distantSequentialFixture(){
 const f=fixture();f.records.set("b",source("b","2026-11-04T07:20:00Z","2026-11-04T08:00:00Z"));
 f.records.get("a")!.document.location="Tokyo Station";f.records.get("b")!.document.location="Hollin University";
 m.route.mockResolvedValue({minutes:40,mode:"TRANSIT",provider:"Google Routes",checkedAt:now.toISOString()});
 return f;
}
it("does not create a short-gap warning for nearby classes or unknown travel",async()=>{
 const f=distantSequentialFixture();f.records.set("b",{...f.records.get("b"),document:{...f.records.get("b")!.document,starts_at:"2026-11-04T07:05:00Z"}});
 m.route.mockResolvedValue(undefined);await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(0);
 m.route.mockResolvedValue({minutes:7,mode:"WALK",provider:"Google Routes",checkedAt:now.toISOString()});
 await scanScheduleUpdates(settings,f.db,now);expect(f.candidates.size).toBe(0);
});
it.each(["buffer","travel_check","small-shortfall"])("retires an unchanged legacy %s warning on reassessment",async kind=>{
 const f=distantSequentialFixture();await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];
 const risks=stored.assessment.scheduleRisks.map((r:any)=>kind==="small-shortfall"?{...r,route:{...r.route,minutes:25}}:{...r,kind,route:undefined});
 f.active.push({id:"legacy",assessment:{...stored.assessment,scheduleRisks:risks},sources:stored.assessment.scheduleSources});
 m.route.mockResolvedValue(undefined);await scanScheduleUpdates(settings,f.db,now);
 expect(f.active[0]).toMatchObject({dismissal_reason:"resolved"});
});
it("retains an evidenced travel concern during provider outage but resolves it after a checked shorter route",async()=>{
 const f=distantSequentialFixture();await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];
 f.active.push({id:"travel",assessment:stored.assessment,sources:stored.assessment.scheduleSources});
 m.route.mockResolvedValue(undefined);await scanScheduleUpdates(settings,f.db,now);expect(f.active[0].dismissed_at).toBeUndefined();
 m.route.mockResolvedValue({minutes:10,mode:"WALK",provider:"Google Routes",checkedAt:now.toISOString()});
 await scanScheduleUpdates(settings,f.db,now);expect(f.active[0]).toMatchObject({dismissal_reason:"resolved"});
});
it.each(["buffer","travel_check","small-shortfall"])("cannot publish a queued legacy %s warning under the new policy",async kind=>{
 const f=distantSequentialFixture();await scanScheduleUpdates(settings,f.db,now);const stored=[...f.candidates.values()][0];
 stored.assessment.scheduleRisks=stored.assessment.scheduleRisks.map((r:any)=>kind==="small-shortfall"?{...r,route:{...r.route,minutes:25}}:{...r,kind,route:undefined});
 await finishScheduleCandidate({...stored,id:"legacy-candidate",lease_token:"lease",created_at:now.toISOString()},f.db);
 expect(f.db.rpc).not.toHaveBeenCalledWith("om_finish_connected_update",expect.anything());
 expect(f.writes).toContainEqual(expect.objectContaining({table:"manager_update_candidates",values:expect.objectContaining({status:"succeeded",last_error:"schedule_policy_changed"})}));
});
