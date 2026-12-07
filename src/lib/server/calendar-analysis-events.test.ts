import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({token:vi.fn(),fetch:vi.fn()}));
vi.mock("./calendar-connector",()=>({getGoogleCalendarAccessToken:m.token}));
import { readAnalysisEvent,patchAnalysisEvent,removeAnalysisEvent } from "./calendar-analysis-events";
const raw={id:"event",etag:'"v1"',summary:"Jason Mraz",eventType:"fromGmail",organizer:{self:true},start:{date:"2026-11-10"},end:{date:"2026-11-11"},description:"source",reminders:{useDefault:false,overrides:[{method:"popup",minutes:30}]}};
beforeEach(()=>{vi.clearAllMocks();m.token.mockResolvedValue("fixture-token");vi.stubGlobal("fetch",m.fetch);});
it("allows owned single Gmail-copy deletion with an exact etag but does not offer unsupported editing",async()=>{
 m.fetch.mockResolvedValue(new Response(JSON.stringify(raw)));
 const event=await readAnalysisEvent("owner","google:event",{} as any);
 expect(event).toMatchObject({canEdit:false,canDelete:true,allDay:true,etag:'"v1"'});
 m.fetch.mockResolvedValue(new Response(null,{status:204}));
 await removeAnalysisEvent("owner",event,{} as any);
 expect(m.fetch.mock.calls.at(-1)?.[1]).toMatchObject({method:"DELETE",headers:{"if-match":'"v1"'}});
});
it("refuses deletion of shared or recurring events",async()=>{
 for(const extra of [{attendees:[{self:true},{email:"guest@example.test"}]},{recurringEventId:"series"},{organizer:{self:false}}]){
  m.fetch.mockResolvedValue(new Response(JSON.stringify({...raw,...extra})));
  const event=await readAnalysisEvent("owner","google:event",{} as any);expect(event.canDelete).toBe(false);
  if("attendees" in extra)expect(event.canEdit).toBe(false);
  await expect(removeAnalysisEvent("owner",event,{} as any)).rejects.toThrow("original calendar");
 }
});
it("fences Google conflicts and verifies the retained notes after a successful patch",async()=>{
 m.fetch.mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default"})));
 const event=await readAnalysisEvent("owner","google:event",{} as any);
 m.fetch.mockResolvedValueOnce(new Response("",{status:412}));
 await expect(patchAnalysisEvent("owner",event,{notes:"preserved"},{} as any)).rejects.toMatchObject({status:409});
 m.fetch.mockResolvedValueOnce(new Response("",{status:200})).mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default",description:"preserved",etag:'"v2"'})));
 await patchAnalysisEvent("owner",event,{notes:"preserved"},{} as any);
 expect(m.fetch.mock.calls.find(([,options])=>options?.method==="PATCH")?.[1].headers).toMatchObject({"if-match":'"v1"'});
});

it("saves and verifies exactly the previewed title, notes and copied reminder before cleanup",async()=>{
 m.fetch.mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default"})));
 const event=await readAnalysisEvent("owner","google:event",{} as any);
 const reminders={useDefault:false,overrides:[{method:"popup",minutes:30}]};
 m.fetch.mockResolvedValueOnce(new Response(null,{status:200})).mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default",summary:"Jason Mraz concert",description:"SS Reserve",reminders:{overrides:[{minutes:30,method:"popup"}],useDefault:false},etag:'"v2"'})));
 await patchAnalysisEvent("owner",event,{title:"Jason Mraz concert",notes:"SS Reserve",reminders},{} as any);
 const request=m.fetch.mock.calls.find(([,o])=>o?.method==="PATCH")![1];
 expect(JSON.parse(request.body)).toEqual({summary:"Jason Mraz concert",description:"SS Reserve",reminders});expect(request.headers["if-match"]).toBe('"v1"');
});
it("patches the approved Google color with an etag and verifies it without changing schedule or reminders",async()=>{
 m.fetch.mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default",colorId:"10"})));
 const event=await readAnalysisEvent("owner","google:event",{} as any);
 m.fetch.mockResolvedValueOnce(new Response(null,{status:200})).mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default",colorId:"3",etag:'"v2"'})));
 await patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"3",colorOnly:true},{} as any);
 const request=m.fetch.mock.calls.find(([,o])=>o?.method==="PATCH")![1];
 expect(JSON.parse(request.body)).toEqual({colorId:"3"});
 expect(request.headers["if-match"]).toBe('"v1"');
});
it("changes only the color on the attendee's copy of an invitation", async () => {
 const invitation = {...raw,eventType:"default",locked:true,organizer:{self:false},attendees:[{self:true,responseStatus:"accepted"}],colorId:"8"};
 m.fetch.mockResolvedValueOnce(new Response(JSON.stringify(invitation)));
 const event = await readAnalysisEvent("owner","google:event",{} as any);
 expect(event).toMatchObject({canEdit:false,canDelete:false,canEditColor:true});
 m.fetch.mockResolvedValueOnce(new Response(null,{status:200}))
   .mockResolvedValueOnce(new Response(JSON.stringify({...invitation,colorId:"9",etag:'"v2"'})));
 await patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"9",colorOnly:true},{} as any);
 const [url,request] = m.fetch.mock.calls.find(([,options]) => options?.method === "PATCH")!;
 expect(new URL(url).searchParams.get("sendUpdates")).toBe("none");
 expect(JSON.parse(request.body)).toEqual({colorId:"9"});
 await expect(patchAnalysisEvent("owner",event,{notes:"Changed details"},{} as any)).rejects.toThrow("Review this event");
});
it("patches only the selected Google label and verifies the label in a fresh read", async () => {
 m.fetch.mockResolvedValueOnce(new Response(JSON.stringify({...raw,eventType:"default",colorId:"8"})));
 const event = await readAnalysisEvent("owner","google:event",{} as any);
 m.fetch.mockResolvedValueOnce(new Response(null,{status:200}))
   .mockResolvedValueOnce(new Response(JSON.stringify({id:"event",eventLabelId:"blueberry"})));
 await patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"9",colorOnly:true,labelId:"blueberry"},{} as any);
 const [url,request] = m.fetch.mock.calls.find(([,options]) => options?.method === "PATCH")!;
 expect(new URL(url).searchParams.get("eventLabelVersion")).toBe("1");
 expect(new URL(url).searchParams.get("sendUpdates")).toBe("none");
 expect(request.headers["if-match"]).toBe('"v1"');
 expect(JSON.parse(request.body)).toEqual({eventLabelId:"blueberry"});
 expect(new URL(m.fetch.mock.calls.at(-1)![0]).searchParams.get("fields")).toBe("id,eventLabelId");
 m.fetch.mockResolvedValueOnce(new Response(null,{status:200}))
   .mockResolvedValueOnce(new Response(JSON.stringify({id:"event",eventLabelId:"graphite"})));
 await expect(patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"9",colorOnly:true,labelId:"blueberry"},{} as any)).rejects.toThrow("could not be verified");
});
function linkedColorFixture(){
 const id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",writes:any[]=[];
 const row:any={id,user_id:"owner",title:"Local concert title",notes:"Local notes",starts_at:"2026-11-10T10:00:00Z",ends_at:"2026-11-10T12:00:00Z",color_id:"10",updated_at:"local-v1",external_event_id:"event"};
 const remote:any={...raw,eventType:"default",summary:"Different remote title",description:"Different remote notes",colorId:"10"};
 m.fetch.mockImplementation(async(_url,options)=>{
  if(options?.method==="PATCH"){Object.assign(remote,JSON.parse(options.body),{etag:'"v2"'});return new Response(JSON.stringify(remote));}
  return new Response(JSON.stringify(remote));
 });
 const db:any={from:()=>{const q:any={};let patch:any;const filters:any[]=[];
  q.select=()=>q;q.eq=(...args:any[])=>{filters.push(args);return q;};q.maybeSingle=()=>q;q.update=(value:any)=>{patch=value;return q;};
  q.then=(resolve:any)=>{if(filters.some(([key,value])=>key==="user_id"&&value!=="owner"))return Promise.resolve(resolve({data:null,error:null}));if(patch){writes.push(patch);Object.assign(row,patch);}return Promise.resolve(resolve({data:patch?[{id}]:{...row},error:null}));};return q;}};
 return {id,db,row,remote,writes};
}
it("changes only color on both linked records while retaining different local and Google event details",async()=>{
 const f=linkedColorFixture(),event=await readAnalysisEvent("owner",f.id,f.db);
 expect(event.externalVersion).toBe('"v1"');
 await patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"3",colorOnly:true},f.db);
 expect(f.writes).toEqual([{color_id:"3",updated_at:expect.any(String)}]);
 expect(f.row).toMatchObject({title:"Local concert title",notes:"Local notes",color_id:"3"});
 expect(f.remote).toMatchObject({summary:"Different remote title",description:"Different remote notes",colorId:"3",reminders:raw.reminders});
 expect(JSON.parse(m.fetch.mock.calls.find(([,options])=>options?.method==="PATCH")![1].body)).toEqual({colorId:"3"});
});
it("rejects a linked Google version change before writing either color",async()=>{
 const f=linkedColorFixture(),event=await readAnalysisEvent("owner",f.id,f.db);f.remote.etag='"changed"';
 await expect(patchAnalysisEvent("owner",event,{notes:event.notes,colorId:"3",colorOnly:true},f.db)).rejects.toMatchObject({status:409});
 expect(f.writes).toHaveLength(0);expect(m.fetch.mock.calls.some(([,options])=>options?.method==="PATCH")).toBe(false);
});

it("patches only the color of an owned Gmail event", async () => {
  m.fetch.mockResolvedValueOnce(new Response(JSON.stringify(raw)));
  const event = await readAnalysisEvent("owner", "google:event", {} as never);
  expect(event).toMatchObject({ canEdit: false, canEditColor: true });
  m.fetch.mockResolvedValueOnce(new Response(null, { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...raw, etag: '"v2"', colorId: "6" })));
  await patchAnalysisEvent("owner", event, { notes: event.notes, colorOnly: true, colorId: "6" }, {} as never);
  const request = m.fetch.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1];
  expect(JSON.parse(String(request?.body))).toEqual({ colorId: "6" });
});
