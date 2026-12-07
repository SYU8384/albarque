import {createHash} from "node:crypto";
import {physicalLocation,type RouteEstimate,type ScheduleEvent} from "@/lib/updates-schedule";
import {createSupabaseAdmin} from "./supabase-admin";
type DB=ReturnType<typeof createSupabaseAdmin>;
/** Server-only opt-in, fixed endpoint, bounded calls and owner-scoped six-hour cache. */
export async function updateRouteEstimate(userId:string,first:ScheduleEvent,second:ScheduleEvent,db:DB,budget:{remaining:number},now=new Date(),options?:{mode?:"TRANSIT"|"DRIVE"|"WALK";fresh?:boolean}):Promise<RouteEstimate|undefined>{
 const key=process.env.ALBARQUE_UPDATES_GOOGLE_ROUTES_KEY,mode=options?.mode??process.env.ALBARQUE_UPDATES_TRAVEL_MODE;
 if(!key||!["TRANSIT","DRIVE","WALK"].includes(mode??"")||!physicalLocation(first.location)||!physicalLocation(second.location)||first.location.trim().toLowerCase()===second.location.trim().toLowerCase())return;
 const id="route:"+createHash("sha256").update(JSON.stringify([first.location,second.location,first.endsAt,second.startsAt,mode])).digest("hex");
 const {data,error}=await db.from("manager_update_calendar_cache").select("payload,fetched_at").eq("user_id",userId).eq("id",id).maybeSingle();if(error)return;
 if(!options?.fresh&&data&&Date.parse(data.fetched_at)>now.getTime()-(Date.parse(first.endsAt)-now.getTime()<86400000?30*60000:6*3600000)){const r=data.payload as unknown as RouteEstimate;return Number.isFinite(r.minutes)&&r.minutes>0&&r.provider==="Google Routes"&&r.mode===mode?r:undefined;}
 if(budget.remaining<=0)return;budget.remaining--;
 try{
  const response=await fetch("https://routes.googleapis.com/directions/v2:computeRoutes",{method:"POST",redirect:"error",headers:{"content-type":"application/json","X-Goog-Api-Key":key,"X-Goog-FieldMask":"routes.duration"},body:JSON.stringify({origin:{address:first.location},destination:{address:second.location},travelMode:mode,...(mode!=="WALK"?{departureTime:first.endsAt}:{})}),signal:AbortSignal.timeout(5000)});
  if(!response.ok)return;
  const value=await response.json() as {routes?:Array<{duration?:string}>},seconds=/^(\d+(?:\.\d+)?)s$/.exec(value.routes?.[0]?.duration??"");if(!seconds||Number(seconds[1])<=0)return;
  const route:RouteEstimate={minutes:Math.ceil(Number(seconds[1])/60),mode:mode as RouteEstimate["mode"],provider:"Google Routes",checkedAt:now.toISOString()};
  const saved=await db.from("manager_update_calendar_cache").upsert({user_id:userId,id,payload:route,active:false,fetched_at:now.toISOString()},{onConflict:"user_id,id"});return saved.error?undefined:route;
 }catch{return;}
}
