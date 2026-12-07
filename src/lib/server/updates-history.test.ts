import { beforeEach, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({run:vi.fn(),list:vi.fn(),gaps:[] as any[],version:"v1",paused:false,briefingAt:"2020-11-07T00:00:00Z"}));
vi.mock("./ai-capabilities",()=>({canRunAiJob:async()=>true}));
vi.mock("./agent-usage",()=>({recordAgentUsageEvent:async()=>{}}));
vi.mock("./updates-related-links",()=>({enrichUpdateLinks:async()=>[]}));
vi.mock("./agent-invocation", () => ({ resolveAgentInvocation: async()=>({run:m.run,workspace:{localePreference:"en",bootstrapAnswers:{voicePreset:"warm_friend",voiceInstructions:"Be brief and friendly."}}}) }));
vi.mock("./connected-update-source", () => ({ getConnectedUpdateSource: async()=>({version:m.version,document:{subject:"Your tickets for Candlelight",received_at:"2020-11-06T10:00:00Z"}}),connectedSettings:async()=>({paused:m.paused,time_zone:"Asia/Tokyo",connected_preferences:{sources:["email","calendar"]}}),updateData:async(p:PromiseLike<{data:unknown}>)=>(await p).data }));
vi.mock("./calendar-gaps", () => ({ listCalendarGaps: (...args:unknown[])=>m.list(...args), checkCalendarGaps: async()=>["missing"] }));
import { parseUpdatesCursor, readUpdatesHistory, preserveCalendarGapUpdates } from "./updates-history";
const id = "10000000-0000-4000-8000-000000000901";
it("validates keyset cursors before they enter a query", () => {
  expect(parseUpdatesCursor("2026-11-08T00:00:00.123456+00:00|" + id)).toEqual({ at: "2026-11-08T00:00:00.123456+00:00", id });
  for (const bad of ["today|bad", "2026-11-08T00:00:00Z|"+id+"|extra", "2026-11-08T00:00:00Z),id.gt.foo|"+id]) expect(() => parseUpdatesCursor(bad)).toThrow();
});
it("reads every publication kind with owner scoping and a stable 50-message keyset page", async () => {
  const calls: unknown[][] = [];
  const rows = Array.from({ length: 51 }, (_, index) => ({ id: id.slice(0,-3) + String(index).padStart(3,"0"), role: "assistant", body: "Saved message", metadata: { calendarGap: { sourceId: "mail" } }, created_at: "2026-11-08T00:00:00Z" }));
  const taskId = "20000000-0000-4000-8000-000000000001";
  Object.assign(rows[0].metadata, { recurringTaskId: taskId, recurringTaskRunId: id, recurringTaskMatches: [] });
  const query: any = { then: (resolve: Function) => resolve({ data: rows }) };
  for (const name of ["select","eq","or","order","limit"]) query[name] = (...args: unknown[]) => { calls.push([name,...args]); return query; };
  const result = await readUpdatesHistory("owner", "feed", { at: "2026-11-08T00:00:00Z", id }, { from: () => query } as never);
  expect(result.messages).toHaveLength(50);
  expect(result.messages[0].recurringPublication).toEqual({ taskId, runId: id });
  expect(result.nextCursor).toBe(rows[49].created_at + "|" + rows[49].id);
  expect(calls).toContainEqual(["eq","user_id","owner"]);
  expect(calls).toContainEqual(["eq","conversation_id","feed"]);
  expect(calls).toContainEqual(["order","id",{ascending:false}]);
  expect(calls.filter(call => call[0] === "or").flat().join(" ")).toContain("metadata->recurringTaskMatches.not.is.null");
  expect(calls.filter(call=>call[0]==="or").flat().join(" ")).not.toContain("dismissed");
});

function gapDatabase() {
 const records=new Map<string,any>();
 const owners=vi.fn(); let token:string|null=null; let leaseSequence=0;
 const rpc=vi.fn(async(name:string,args?:any)=>{if(name==="om_claim_calendar_gap_discovery"){if(token)return{data:null};token="lease-"+(++leaseSequence);return{data:token};}if(name==="om_calendar_gap_discovery_current")return{data:token===args.p_token};if(name==="om_finish_calendar_gap_discovery"){if(token===args.p_token)token=null;return{data:true};}return{data:m.briefingAt};});
 const db={rpc,from:()=>{let selectedId="", structuredOnly=false; const q:any={}; for(const key of ["select","order","or"])q[key]=()=>q;
 q.eq=(key:string,value:string)=>{if(key==="metadata->calendarGap->>sourceId")structuredOnly=true;if(key==="id")selectedId=value;if(key==="user_id")owners(value);return q;};
 q.maybeSingle=async()=>({data:records.get(selectedId)??null});
 q.limit=async()=>({data:structuredOnly ? [] : [{id:"old-ticket-publication",metadata:{proactive:{sourceMessageId:"mail",highlight:{summary:"The ticket details are missing."}}}}]});
 q.insert=async(row:any)=>{if(records.has(row.id))return{error:{code:"23505"}};records.set(row.id,row);return{error:null};};
 return q;}};
 return {db:db as never,records,owners,rpc};
}
beforeEach(()=>{m.version="v1";m.paused=false;m.briefingAt="2020-11-07T00:00:00Z";m.gaps=[{id:"mail",event:{title:"Candlelight",startsAt:"2020-11-07T08:30:00Z",timeZone:"Asia/Tokyo",location:"観世能楽堂"}}];m.list.mockReset().mockImplementation(async()=>({gaps:m.gaps}));m.run.mockReset().mockResolvedValue({reply:"Your Candlelight ticket was for November 7 at 17:30. I can still add it to your calendar."});});
it("recovers an elapsed gap despite incomplete older prose, publishes once with configured voice and retains it",async()=>{
 const {db,records,owners}=gapDatabase();
 await preserveCalendarGapUpdates("owner","feed",db);
 expect(records.size).toBe(1);
 expect([...records.values()][0]).toMatchObject({user_id:"owner",conversation_id:"feed",metadata:{calendarGap:{sourceId:"mail",sourceVersion:"v1"}}});
 expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("Be brief and friendly.");
 await preserveCalendarGapUpdates("owner","feed",db);
 expect(m.run).toHaveBeenCalledOnce();
 m.gaps=[];
 await preserveCalendarGapUpdates("owner","feed",db);
 expect(records.size).toBe(1);
 expect(owners.mock.calls.every(([owner])=>owner==="owner")).toBe(true);
});
it("has the manager ask about the time for an all-day placeholder, and only for one",async()=>{
 const {db}=gapDatabase();
 m.gaps=[{id:"mail",event:{title:"Joint seminar dinner",startsAt:"2020-12-18T12:00:00.000Z",allDay:true,timeZone:"Asia/Tokyo",location:""}}];
 await preserveCalendarGapUpdates("owner","feed",db);
 const placeholderPrompt=m.run.mock.calls[0][1].backgroundPrompt as string;
 expect(placeholderPrompt).toContain("all-day placeholder");
 expect(placeholderPrompt).toContain("ask what time it starts");
 expect(placeholderPrompt).toContain("reply here with the time");
 m.run.mockClear(); m.gaps=[{id:"mail2",event:{title:"Candlelight",startsAt:"2020-11-07T08:30:00Z",timeZone:"Asia/Tokyo",location:"Hall"}}];
 await preserveCalendarGapUpdates("owner","feed2",gapDatabase().db);
 expect(m.run.mock.calls[0][1].backgroundPrompt).not.toContain("ask what time it starts");
});
it.each(["source","pause"])("rechecks %s after generation before publishing",async(change)=>{
 const {db,records}=gapDatabase();
 m.run.mockImplementation(async()=>{if(change==="pause")m.paused=true;else m.version="v2";return{reply:"Your ticket is ready."};});
 await preserveCalendarGapUpdates("owner","feed",db);
 expect(records.size).toBe(0);
});

it("holds newly discovered calendar commitments until their daily briefing without running inference",async()=>{
 const {db,records}=gapDatabase();m.briefingAt=new Date(Date.now()+3600000).toISOString();
 await preserveCalendarGapUpdates("owner","feed",db);
 expect(m.run).not.toHaveBeenCalled();expect(records.size).toBe(0);
});

it("coalesces concurrent discovery before scanning or inference",async()=>{
 const {db}=gapDatabase();
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 m.list.mockImplementation(async()=>{await blocked;return{gaps:m.gaps};});
 const first=preserveCalendarGapUpdates("owner","feed",db);
 const second=preserveCalendarGapUpdates("owner","feed",db);
 await new Promise(resolve=>setTimeout(resolve,0));
 expect(m.list).toHaveBeenCalledOnce();
 release();await Promise.all([first,second]);expect(m.run).toHaveBeenCalledOnce();
});
it("releases failed scans for retry and does not publish after losing the lease",async()=>{
 const {db,records,rpc}=gapDatabase();m.list.mockRejectedValueOnce(new Error("provider unavailable"));
 await expect(preserveCalendarGapUpdates("owner","feed",db)).rejects.toThrow("provider unavailable");
 expect(rpc).toHaveBeenCalledWith("om_finish_calendar_gap_discovery",expect.objectContaining({p_succeeded:false}));
 await preserveCalendarGapUpdates("owner","feed",db);expect(records.size).toBe(1);
 const other=gapDatabase();
 m.run.mockImplementation(async()=>{other.rpc.mockImplementation(async(name)=>({data:name==="om_calendar_gap_discovery_current"?false:null}));return{reply:"Late answer"};});
 await preserveCalendarGapUpdates("owner","feed",other.db);expect(other.records.size).toBe(0);
});
it("skips scanning when another instance holds the lease or claim fails",async()=>{
 const {db,rpc}=gapDatabase();rpc.mockResolvedValueOnce({data:null});
 await preserveCalendarGapUpdates("owner","feed",db);expect(m.list).not.toHaveBeenCalled();
 rpc.mockResolvedValueOnce({data:null,error:new Error("offline")} as any);
 await expect(preserveCalendarGapUpdates("owner","feed",db)).rejects.toThrow("claim");expect(m.list).not.toHaveBeenCalled();
});
it("discovers the next new commitment on a later claim without duplicating the first publication",async()=>{
 const {db,records}=gapDatabase();const first=m.gaps[0];
 m.gaps=[first,{id:"second-mail",event:{...first.event,title:"Another event",startsAt:"2020-11-08T08:30:00Z"}}];
 await preserveCalendarGapUpdates("owner","feed",db);expect(records.size).toBe(1);
 await preserveCalendarGapUpdates("owner","feed",db);expect(records.size).toBe(2);
 expect([...records.values()].map(row=>row.metadata.calendarGap.sourceId)).toEqual(["mail","second-mail"]);
 expect(m.run).toHaveBeenCalledTimes(2);
});