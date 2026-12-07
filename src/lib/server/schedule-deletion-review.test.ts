import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({token:vi.fn(),evidence:vi.fn(),source:vi.fn(),files:vi.fn(),retrieve:vi.fn(),fetch:vi.fn()}));
vi.mock("./calendar-connector",()=>({getGoogleCalendarAccessToken:m.token}));
vi.mock("./email-evidence",()=>({evidencePacketCurrent:m.evidence,retrieveEmailEvidence:m.retrieve}));
vi.mock("./sent-review-attachments",()=>({loadReviewAttachments:m.files}));
vi.mock("./connected-update-source",()=>({getConnectedUpdateSource:m.source,updateData:async(q:PromiseLike<{data:unknown;error?:unknown}>)=>{const result=await q;if(result.error)throw result.error;return result.data;}}));
import {deleteScheduleOccurrence,savedScheduleDeletionReview,scheduleDeletionReview} from "./schedule-deletion-review";
const occurrence={id:"google:instance_20261119T014000Z",title:"Seminar",startsAt:"2026-11-19T10:40:00+09:00",endsAt:"2026-11-19T12:20:00+09:00",location:"Room",seriesId:"series"};
const proposal={occurrence,reason:"Tuesday replaces Thursday",evidence:[{sourceId:"mail",title:"Schedule",quote:"Tuesday 17 November: seminar"}]};
const event={id:occurrence.id.slice(7),summary:occurrence.title,etag:'"v1"',status:"confirmed",recurringEventId:"series",start:{dateTime:occurrence.startsAt},end:{dateTime:occurrence.endsAt},originalStartTime:{dateTime:occurrence.startsAt},location:"Room",organizer:{self:true}};
function fixture(){
 const claims=new Map<string,any>();const finding:any={dismissed_at:null,assessment:{calendarReview:true,reviewDeletionProposals:[proposal],reviewAttachmentChecks:[],reviewRetrieval:{query:"seminar",seedIds:["mail"],fingerprint:"fp"},emailEvidence:{fingerprint:"v1"}},sources:[{id:"mail",type:"email",version:"v1"}]};
 const db:any={from:(table:string)=>{let owner="",id="",ids:string[]|undefined,op="select",value:any;const q:any={select:()=>q,eq:(key:string,v:string)=>{if(key==="user_id")owner=v;if(key==="id")id=v;return q;},in:(_key:string,v:string[])=>{ids=v;return q;},is:()=>q,maybeSingle:()=>q,insert:(v:any)=>{op="insert";value=v;return q;},update:(v:any)=>{op="update";value=v;return q;},then:(resolve:any)=>{if(op==="insert"){if(claims.has(value.id))return Promise.resolve(resolve({error:{code:"23505"}}));claims.set(value.id,value);return Promise.resolve(resolve({data:null}));}if(op==="update"){if(table==="manager_update_findings"){if(owner==="owner"&&!finding.dismissed_at)Object.assign(finding,value);}else claims.set(id,{...claims.get(id),...value});return Promise.resolve(resolve({data:null}));}if(table==="manager_update_calendar_cache")return Promise.resolve(resolve({data:owner==="owner"?[...claims].filter(([key])=>ids?.includes(key)).map(([key,row])=>({id:key,payload:row.payload})):[]}));return Promise.resolve(resolve({data:table==="manager_update_findings"&&owner==="owner"?finding:null}));}};return q;}};
 return {db,claims,finding};
}
beforeEach(()=>{vi.clearAllMocks();m.token.mockResolvedValue("token");m.evidence.mockResolvedValue(true);m.files.mockResolvedValue([]);m.retrieve.mockResolvedValue({fingerprint:"fp",coverage:{truncated:false}});m.source.mockResolvedValue({version:"v1"});m.fetch.mockImplementation(async (_url:string,init:RequestInit)=>init.method==="DELETE"?new Response(null,{status:204}):new Response(JSON.stringify(event)));vi.stubGlobal("fetch",m.fetch);});
it("reads without writing and deletes only the approved instance with its etag",async()=>{
 const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);expect(m.fetch.mock.calls.every(call=>call[1].method!=="DELETE")).toBe(true);
 m.fetch.mockImplementation(async (_url:string,init:RequestInit)=>init.method==="DELETE"?new Response(null,{status:204}):m.fetch.mock.calls.some(call=>call[1].method==="DELETE")?new Response(null,{status:410}):new Response(JSON.stringify(event)));
 expect(await deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:review.proposals[0].revision},f.db)).toEqual({status:"deleted",resolved:true});
 expect(f.finding).toMatchObject({dismissal_reason:"resolved"});expect(f.finding.dismissed_at).toEqual(expect.any(String));
 const write=m.fetch.mock.calls.find(call=>call[1].method==="DELETE")!;expect(write[0]).toContain(encodeURIComponent(event.id));expect(write[0]).not.toContain("/series?");expect(write[1].headers["if-match"]).toBe('"v1"');
});
it("rejects changed evidence and foreign findings before any write",async()=>{
 const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);m.evidence.mockResolvedValue(false);
 await expect(deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:review.proposals[0].revision},f.db)).rejects.toThrow("evidence changed");
 await expect(scheduleDeletionReview("foreign","finding",f.db)).rejects.toMatchObject({status:404});expect(m.fetch.mock.calls.some(call=>call[1].method==="DELETE")).toBe(false);
});
it("rejects a changed instance or a series master",async()=>{
 const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);m.fetch.mockResolvedValue(new Response(JSON.stringify({...event,etag:'"v2"'})));
 await expect(deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:review.proposals[0].revision},f.db)).rejects.toThrow("changed");
 m.fetch.mockResolvedValue(new Response(JSON.stringify({...event,recurrence:["RRULE:FREQ=WEEKLY"]})));expect((await scheduleDeletionReview("owner","finding",f.db)).proposals[0].available).toBe(false);
 expect(m.fetch.mock.calls.some(call=>call[1].method==="DELETE")).toBe(false);
});
it("never retries an uncertain provider deletion",async()=>{
 const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);m.fetch.mockImplementation(async (_url:string,init:RequestInit)=>{if(init.method==="DELETE")throw new Error("lost response");return new Response(JSON.stringify(event));});
 const input={eventId:occurrence.id,revision:review.proposals[0].revision};expect(await deleteScheduleOccurrence("owner","finding",input,f.db)).toEqual({status:"unverified"});expect(await deleteScheduleOccurrence("owner","finding",input,f.db)).toEqual({status:"unverified"});expect(m.fetch.mock.calls.filter(call=>call[1].method==="DELETE")).toHaveLength(1);
});

it("rejects changed or incomplete schedule attachments before any deletion",async()=>{
 const f=fixture();(f.finding.assessment as any).reviewAttachmentChecks=[{messageId:"mail",attachments:[{id:"pdf",sha256:"expected"}],complete:true}];
 m.files.mockResolvedValue([{attachmentId:"pdf",filename:"Schedule.pdf",status:"read",sha256:"changed",sections:[]}]);
 await expect(scheduleDeletionReview("owner","finding",f.db)).rejects.toThrow("attachment changed");expect(m.fetch).not.toHaveBeenCalled();
});it("blocks an old proposal when the related-email search changes",async()=>{
 const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);m.retrieve.mockResolvedValue({fingerprint:"new-mail",coverage:{truncated:false}});
 await expect(deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:review.proposals[0].revision},f.db)).rejects.toThrow("evidence changed");expect(m.fetch.mock.calls.some(call=>call[1].method==="DELETE")).toBe(false);
});

it("reads the saved proposal without checking providers or refreshing evidence",async()=>{
  const f=fixture();
  await expect(savedScheduleDeletionReview("owner","finding",f.db)).resolves.toEqual({proposals:[proposal]});
  await expect(savedScheduleDeletionReview("foreign","finding",f.db)).rejects.toMatchObject({status:404});
  expect(m.evidence).not.toHaveBeenCalled();
  expect(m.retrieve).not.toHaveBeenCalled();
  expect(m.fetch).not.toHaveBeenCalled();
});
it("checks calendar availability only for the requested dates",async()=>{
  const f=fixture();
  const other={...proposal,occurrence:{...occurrence,id:"google:other",startsAt:"2026-11-26T10:40:00+09:00"}};
  f.finding.assessment.reviewDeletionProposals.push(other);
  const result=await scheduleDeletionReview("owner","finding",f.db,[occurrence.id]);
  expect(result.proposals).toMatchObject([{occurrence,available:true}]);
  expect(m.fetch).toHaveBeenCalledTimes(1);
});

it("reads a removed date back as removed and resolves the review only when every proposed date is gone",async()=>{
  const f=fixture();
  const other={...proposal,occurrence:{...occurrence,id:"google:other_20261126T014000Z",startsAt:"2026-11-26T10:40:00+09:00",endsAt:"2026-11-26T12:20:00+09:00"}};
  f.finding.assessment.reviewDeletionProposals.push(other);
  const otherEvent={...event,id:"other_20261126T014000Z",start:{dateTime:other.occurrence.startsAt},end:{dateTime:other.occurrence.endsAt},originalStartTime:{dateTime:other.occurrence.startsAt}};
  const gone=new Set<string>();
  m.fetch.mockImplementation(async (url:string,init:RequestInit)=>{
    const raw=decodeURIComponent(url.split("/").pop()!.split("?")[0]);
    if(init.method==="DELETE"){gone.add(raw);return new Response(null,{status:204});}
    if(gone.has(raw))return new Response(null,{status:410});
    return new Response(JSON.stringify(raw===otherEvent.id?otherEvent:event));
  });
  const review=await scheduleDeletionReview("owner","finding",f.db);
  const first=review.proposals.find(item=>item.occurrence.id===occurrence.id)!;
  expect(await deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:first.revision},f.db)).toEqual({status:"deleted",resolved:false});
  expect(f.finding.dismissed_at).toBeNull();
  const saved=(await savedScheduleDeletionReview("owner","finding",f.db)).proposals;
  expect(saved.map(item=>[item.occurrence.id,item.removal])).toEqual([[occurrence.id,"deleted"],[other.occurrence.id,undefined]]);
  expect(f.finding.assessment.reviewDeletionProposals[0]).not.toHaveProperty("removal");
  const second=(await scheduleDeletionReview("owner","finding",f.db,[other.occurrence.id])).proposals[0];
  expect(await deleteScheduleOccurrence("owner","finding",{eventId:other.occurrence.id,revision:second.revision},f.db)).toEqual({status:"deleted",resolved:true});
  expect(f.finding).toMatchObject({dismissal_reason:"resolved"});
});
it("keeps the review open when a removal could not be confirmed",async()=>{
  const f=fixture(),review=await scheduleDeletionReview("owner","finding",f.db);
  m.fetch.mockImplementation(async (_url:string,init:RequestInit)=>init.method==="DELETE"?new Response(null,{status:204}):new Response(JSON.stringify(event)));
  expect(await deleteScheduleOccurrence("owner","finding",{eventId:occurrence.id,revision:review.proposals[0].revision},f.db)).toEqual({status:"unverified",resolved:false});
  expect(f.finding.dismissed_at).toBeNull();
  expect((await savedScheduleDeletionReview("owner","finding",f.db)).proposals[0].removal).toBe("unverified");
});
