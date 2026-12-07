import {expect,it} from "vitest";
import {emailScheduleEvent,schedulePairs,scheduleRisk,scheduleRiskStillSupported,type ScheduleEvent} from "./updates-schedule";
const now=new Date("2026-11-03T12:00:00Z");
const event=(id:string,start:string,end:string,patch:Partial<ScheduleEvent>={}):ScheduleEvent=>({id,type:"calendar",version:"v",title:id,startsAt:start,endsAt:end,location:"",tentative:false,...patch});
it("computes real overlap across explicit time zones, including contained intervals",()=>{
 const a=event("dentist","2026-11-17T15:00:00+09:00","2026-11-17T16:00:00+09:00"),b=event("club","2026-11-17T06:15:00Z","2026-11-17T07:15:00Z");
 const [pair]=schedulePairs([a,b],now);
 expect(scheduleRisk(pair.first,pair.second,pair.gap)).toMatchObject({kind:"overlap",minutes:45,second:{tentative:false}});
 const c=event("inside","2026-11-17T15:15:00+09:00","2026-11-17T15:30:00+09:00");
 expect(scheduleRisk(a,c,-45)?.minutes).toBe(15);
});
it("keeps short gaps quiet while comparing adjacent journeys",()=>{
 const events=[event("a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z"),event("b","2026-11-04T10:05:00Z","2026-11-04T11:00:00Z"),event("c","2026-11-04T12:00:00Z","2026-11-04T13:00:00Z")];
 expect(schedulePairs(events,now).map(p=>scheduleRisk(p.first,p.second,p.gap)?.kind)).toEqual([undefined,undefined]);
 expect(schedulePairs(events,now).some(p=>p.first.id==="a"&&p.second.id==="c")).toBe(false);
});
it("requires a real estimate and physical locations to assert insufficient travel time",()=>{
 const a=event("a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z",{location:"Tokyo Station"}),b=event("b","2026-11-04T10:20:00Z","2026-11-04T11:00:00Z",{location:"Hollin University"});
 expect(scheduleRisk(a,b,20)).toBeUndefined();
 const route={minutes:40,mode:"TRANSIT" as const,provider:"Google Routes" as const,checkedAt:now.toISOString()};
 expect(scheduleRisk(a,b,20,route)).toMatchObject({kind:"travel",minutes:20,route:{minutes:40}});
 expect(scheduleRisk(a,{...b,location:"Online"},20,route)).toBeUndefined();
});
it("does not report a timed holiday period as overlapping a class inside it",()=>{
 const holidays=event("holidays","2026-11-10T00:00:00+09:00","2026-11-25T00:00:00+09:00",{title:"❄️ Winter Holidays",allDay:false});
 const seminar=event("seminar","2026-11-14T15:05:00+09:00","2026-11-14T16:45:00+09:00",{title:"Hale Seminar"});
 expect(schedulePairs([holidays,seminar],now)).toEqual([]);
 expect(scheduleRisk(holidays,seminar,-100)).toBeUndefined();
 expect(scheduleRiskStillSupported({kind:"overlap",first:holidays,second:seminar,minutes:100})).toBe(false);
});
it("ignores missing ends, all-day/date-only values, expired and invalid intervals",()=>{
 expect(schedulePairs([event("a","2026-11-04","2026-11-05"),event("b","2026-11-04T09:00:00Z",""),event("c","2026-10-04T09:00:00Z","2026-10-04T10:00:00Z")],now)).toEqual([]);
});
it("parses only explicit dated email intervals, keeping invitations tentative",()=>{
 const mail={id:"m",version:"v",title:"Chat Club",body:"Session: 2026-11-17 15:15–16:15. Please decide whether to attend."};
 expect(emailScheduleEvent(mail,"Asia/Tokyo",now)).toMatchObject({startsAt:"2026-11-17T06:15:00.000Z",endsAt:"2026-11-17T07:15:00.000Z",tentative:true});
 for(const body of ["Tomorrow 15:15–16:15","2026-11-17 15:15","2026-11-17 15:15–16:15 weekly","2026-11-17 15:15–16:15 EST","2026-11-17 15:15–16:15 and 2026-11-18 15:15–16:15"])
 expect(emailScheduleEvent({...mail,body},"Asia/Tokyo",now)).toBeUndefined();
});
it("does not guess DST folds or gaps",()=>{
 const mail={id:"m",version:"v",title:"Meeting",body:"2026-11-01 01:15–01:45"};
 expect(emailScheduleEvent(mail,"America/New_York",new Date("2026-10-30T00:00:00Z"))).toBeUndefined();
});
it("supports explicit UTC iCalendar occurrences without inventing recurrence",()=>{
 const mail={id:"m",version:"v",title:"Meeting",body:"DTSTART:20261104T090000Z\nDTEND:20261104T100000Z"};
 expect(emailScheduleEvent(mail,"Asia/Tokyo",now)).toMatchObject({startsAt:"2026-11-04T09:00:00Z"});
 expect(emailScheduleEvent({...mail,body:mail.body+"\nRRULE:FREQ=WEEKLY"},"Asia/Tokyo",now)).toBeUndefined();
});

it("supports the club example with a year derived from a recent message, preserving uncertainty",()=>{
 const mail={id:"m",version:"v",title:"Japanese Chat Club",body:"November 17 session: 15:15–16:15.",receivedAt:"2026-11-01T00:00:00Z"};
 expect(emailScheduleEvent(mail,"Asia/Tokyo",now)).toMatchObject({startsAt:"2026-11-17T06:15:00.000Z",dateInferred:true,tentative:true});
 expect(emailScheduleEvent({...mail,title:"Fwd: Japanese Chat Club"},"Asia/Tokyo",now)).toBeUndefined();
 expect(emailScheduleEvent({...mail,receivedAt:undefined},"Asia/Tokyo",now)).toBeUndefined();
 expect(emailScheduleEvent({...mail,body:"November 17, 2026 15:15–16:15"},"Asia/Tokyo",now)).toMatchObject({startsAt:"2026-11-17T06:15:00.000Z"});
});

it("checks long-distance connections beyond the old three-hour cutoff without inventing a shortfall",()=>{
 const a=event("a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z",{location:"Tokyo Station"});
 const b=event("b","2026-11-04T14:00:00Z","2026-11-04T15:00:00Z",{location:"Hiroshima Station"});
 const [pair]=schedulePairs([a,b],now);
 expect(pair.gap).toBe(240);expect(scheduleRisk(a,b,pair.gap)).toBeUndefined();
 expect(scheduleRisk(a,b,pair.gap,{minutes:270,mode:"TRANSIT",provider:"Google Routes",checkedAt:now.toISOString()})).toMatchObject({kind:"travel",minutes:240});
});
it("supports a bounded advance-planning horizon without changing the default near-term interface",()=>{
 const a=event("a","2026-12-01T09:00:00Z","2026-12-01T10:00:00Z"),b=event("b","2026-12-01T10:10:00Z","2026-12-01T11:00:00Z");
 expect(schedulePairs([a,b],now)).toEqual([]);expect(schedulePairs([a,b],now,45)).toHaveLength(1);
});
it("ignores informational entries before pairing journeys and guards direct risk calls",()=>{
 const a=event("a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z");
 const b=event("b","2026-11-04T10:05:00Z","2026-11-04T11:00:00Z");
 const memo=event("memo","2026-11-04T09:30:00Z","2026-11-04T10:02:00Z",{blocksTime:false});
 expect(schedulePairs([a,memo,b],now).map(p=>[p.first.id,p.second.id])).toEqual([["a","b"]]);
 expect(scheduleRisk(a,memo,-30)).toBeUndefined();
 expect(scheduleRisk(memo,b,3)).toBeUndefined();
});

it("keeps nearby back-to-back classes quiet, with or without a route",()=>{
 const a=event("class-a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z",{location:"Campus building A"});
 const b=event("class-b","2026-11-04T10:05:00Z","2026-11-04T11:00:00Z",{location:"Campus building B"});
 const route={minutes:7,mode:"WALK" as const,provider:"Google Routes" as const,checkedAt:now.toISOString()};
 expect(scheduleRisk(a,b,5)).toBeUndefined();expect(scheduleRisk(a,b,5,route)).toBeUndefined();
 expect(scheduleRisk(a,b,5,{...route,minutes:14})).toBeUndefined();
 expect(scheduleRisk(a,b,5,{...route,minutes:15})).toMatchObject({kind:"travel",minutes:5});
 for(const patch of [{location:""},{location:"Online"},{location:b.location},{tentative:true},{dateInferred:true},{estimatedEnd:true}]){
  expect(scheduleRisk({...a,...patch},b,5,{...route,minutes:40})).toBeUndefined();
 }
 for(const minutes of [NaN,Infinity,0,-1])expect(scheduleRisk(a,b,5,{...route,minutes})).toBeUndefined();
 expect(scheduleRisk(a,b,5,{...route,minutes:40,checkedAt:"invalid"})).toBeUndefined();
});
it("rejects old speculative risks while retaining checked substantial travel risks",()=>{
 const a=event("a","2026-11-04T09:00:00Z","2026-11-04T10:00:00Z",{location:"Tokyo Station"});
 const b=event("b","2026-11-04T10:05:00Z","2026-11-04T11:00:00Z",{location:"Hollin University"});
 const risk={kind:"travel" as const,first:a,second:b,minutes:5,route:{minutes:40,mode:"TRANSIT" as const,provider:"Google Routes" as const,checkedAt:now.toISOString()}};
 expect(scheduleRiskStillSupported(risk)).toBe(true);
 expect(scheduleRiskStillSupported({...risk,kind:"buffer"})).toBe(false);
 expect(scheduleRiskStillSupported({...risk,kind:"travel_check",route:undefined})).toBe(false);
 expect(scheduleRiskStillSupported({...risk,route:{...risk.route,minutes:7}})).toBe(false);
});

it("rejects saved invitation overlaps and new unconfirmed calendar entries", () => {
 const session = event("supporter-session","2026-11-17T06:00:00Z","2026-11-17T07:00:00Z");
 const invitation = event("book-night","2026-11-17T06:00:00Z","2026-11-17T07:00:00Z",{type:"email",tentative:true});
 expect(scheduleRiskStillSupported({kind:"overlap",first:session,second:invitation,minutes:60})).toBe(false);
 expect(scheduleRisk(session,{...invitation,type:"calendar"},-60)).toBeUndefined();
 expect(scheduleRisk(session,{...invitation,type:"calendar",tentative:false},-60)?.kind).toBe("overlap");
});
