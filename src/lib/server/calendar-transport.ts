import { readAnalysisEvent } from "./calendar-analysis-events";
import { createSupabaseAdmin } from "./supabase-admin";
import { updateRouteEstimate } from "./updates-routes";
import { physicalLocation, type ScheduleEvent } from "@/lib/updates-schedule";
export async function checkCalendarTransport(userId:string,args:Record<string,unknown>){
  if(Object.keys(args).some(key=>!["firstEventId","secondEventId","modes","arrivalBufferMinutes"].includes(key))||
    typeof args.firstEventId!=="string"||typeof args.secondEventId!=="string"||args.firstEventId===args.secondEventId||
    !Array.isArray(args.modes)||args.modes.length<1||args.modes.length>3||!args.modes.every(mode=>["TRANSIT","DRIVE","WALK"].includes(mode))||
    !Number.isInteger(args.arrivalBufferMinutes)||Number(args.arrivalBufferMinutes)<0||Number(args.arrivalBufferMinutes)>240)
    throw new Error("TOOL_INVALID_ARGUMENTS");
  const db=createSupabaseAdmin();
  const [first,second]=await Promise.all([readAnalysisEvent(userId,args.firstEventId,db),readAnalysisEvent(userId,args.secondEventId,db)]);
  if(first.allDay||second.allDay||!first.endsAt||!second.startsAt||!physicalLocation(first.location)||!physicalLocation(second.location))
    return {status:"needs_clarification",reason:"Confirm physical locations, the first event's finish and the second event's start. Date-only entries do not establish a departure time."};
  if(first.declined||second.declined||first.tentative||second.tentative)return {status:"needs_clarification",reason:"Confirm whether you will attend both events."};
  if(Date.parse(second.endsAt??second.startsAt)<=Date.now())return {status:"elapsed",reason:"This connection is in the past. No current route was requested."};
  const availableMinutes=Math.floor((Date.parse(second.startsAt)-Date.parse(first.endsAt))/60000);
  const buffer=Number(args.arrivalBufferMinutes);
  const schedule=(event:typeof first):ScheduleEvent=>({id:event.id,type:"calendar",version:event.version,title:event.title,startsAt:event.startsAt,
    endsAt:event.endsAt??"",location:event.location,tentative:Boolean(event.tentative)});
  const budget={remaining:3},checkedAt=new Date();
  const estimates=await Promise.all([...new Set(args.modes as Array<"TRANSIT"|"DRIVE"|"WALK">)].map(async mode=>{
    const route=availableMinutes>=0?await updateRouteEstimate(userId,schedule(first),schedule(second),db,budget,checkedAt,{mode,fresh:true}):undefined;
    const query=new URLSearchParams({api:"1",origin:first.location,destination:second.location,travelmode:mode==="TRANSIT"?"transit":mode==="DRIVE"?"driving":"walking"});
    return {mode,...(route?{estimate:route,remainingMinutes:availableMinutes-route.minutes-buffer}:{}),
      status:route?"estimated":"unavailable",directionsUrl:"https://www.google.com/maps/dir/?"+query};
  }));
  return {status:estimates.some(item=>item.estimate)?"checked":"route_unavailable",origin:first.location,destination:second.location,
    departure:first.endsAt,arrival:second.startsAt,availableMinutes,arrivalBufferMinutes:buffer,checkedAt:checkedAt.toISOString(),estimates,
    caveats:["Arrival buffer is the supplied planning assumption, not a provider fact.","Walking, transfers and venue entry may need more time.",
      ...(first.notes&&/estimat|typically|tentative|推定|暂定|预计/i.test(first.notes)?["The first event's finish is estimated; confirm it before relying on this connection."]:[])],
    instructions:"Report actual returned estimates and their modes/age. Missing estimates are unknown, never zero or impossible. Offer the directions links for verification. Do not book, send, cancel or change events."};
}
