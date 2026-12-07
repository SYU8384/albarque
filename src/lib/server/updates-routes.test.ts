import {afterEach,expect,it,vi} from "vitest";
import {updateRouteEstimate} from "./updates-routes";
import type {ScheduleEvent} from "@/lib/updates-schedule";
const first:ScheduleEvent={id:"a",type:"calendar",version:"v",title:"A",startsAt:"2026-11-04T09:00:00Z",endsAt:"2026-11-04T10:00:00Z",location:"Tokyo Station",tentative:false},second={...first,id:"b",location:"Hollin University"};
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
function db(cached:unknown=null){
 const filters:unknown[]=[],upsert=vi.fn(async()=>({error:null}));
 const q:any={select:()=>q,eq:(...args:unknown[])=>{filters.push(args);return q;},maybeSingle:async()=>({data:cached,error:null}),upsert};
 return {db:{from:()=>q} as any,filters,upsert};
}
it("makes no external call without an explicit provider key and travel mode",async()=>{
 const fetch=vi.fn();vi.stubGlobal("fetch",fetch);const d=db();
 expect(await updateRouteEstimate("owner",first,second,d.db,{remaining:4})).toBeUndefined();expect(fetch).not.toHaveBeenCalled();
});
it("uses the fixed provider endpoint, parses durations, bounds calls and scopes the cache",async()=>{
 vi.stubEnv("ALBARQUE_UPDATES_GOOGLE_ROUTES_KEY","fixture-key");vi.stubEnv("ALBARQUE_UPDATES_TRAVEL_MODE","TRANSIT");
 const fetch=vi.fn(async()=>({ok:true,json:async()=>({routes:[{duration:"2400s"}]})}));vi.stubGlobal("fetch",fetch);
 const d=db(),budget={remaining:1};
 expect(await updateRouteEstimate("owner",first,second,d.db,budget)).toMatchObject({minutes:40,mode:"TRANSIT",provider:"Google Routes"});
 expect(fetch).toHaveBeenCalledWith("https://routes.googleapis.com/directions/v2:computeRoutes",expect.objectContaining({redirect:"error",body:expect.stringContaining('"departureTime":"2026-11-04T10:00:00Z"')}));
 expect(d.filters).toContainEqual(["user_id","owner"]);expect(budget.remaining).toBe(0);
 expect(await updateRouteEstimate("owner",first,second,d.db,budget)).toBeUndefined();expect(fetch).toHaveBeenCalledTimes(1);
});
it("does not invent an estimate after a provider failure or for online locations",async()=>{
 vi.stubEnv("ALBARQUE_UPDATES_GOOGLE_ROUTES_KEY","fixture-key");vi.stubEnv("ALBARQUE_UPDATES_TRAVEL_MODE","TRANSIT");const fetch=vi.fn(async()=>({ok:false}));vi.stubGlobal("fetch",fetch);
 expect(await updateRouteEstimate("owner",first,second,db().db,{remaining:1})).toBeUndefined();
 expect(await updateRouteEstimate("owner",first,{...second,location:"Zoom"},db().db,{remaining:1})).toBeUndefined();expect(fetch).toHaveBeenCalledTimes(1);
});
