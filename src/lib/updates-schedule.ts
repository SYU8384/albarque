import { calendarBlocksTime, type CalendarTimeMeaning } from "./calendar-time-meaning";
export type ScheduleEvent=CalendarTimeMeaning & {id:string;type:"calendar"|"email";version:string;title:string;startsAt:string;endsAt:string;location:string;tentative:boolean;dateInferred?:boolean;estimatedEnd?:boolean};
export type RouteEstimate={minutes:number;mode:"TRANSIT"|"DRIVE"|"WALK";provider:"Google Routes";checkedAt:string};
export type ScheduleRisk={kind:"overlap"|"buffer"|"travel"|"travel_check";first:ScheduleEvent;second:ScheduleEvent;minutes:number;route?:RouteEstimate};
const instant=/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
export function validScheduleEvent(e:ScheduleEvent,now:Date,lookaheadDays=14){
 const a=Date.parse(e.startsAt),b=Date.parse(e.endsAt);
 return instant.test(e.startsAt)&&instant.test(e.endsAt)&&Number.isFinite(a)&&Number.isFinite(b)&&b>a&&b>now.getTime()&&a<=now.getTime()+lookaheadDays*86400000;
}
export function physicalLocation(value:string){const s=value.trim();return s.length>=3&&s.length<=500&&!/https?:|\b(?:online|zoom|teams|remote|tbd|tba|to be confirmed)\b|オンライン|未定|线上|線上/i.test(s);}
function reservesScheduleTime(event: ScheduleEvent) {
 return event.type === "calendar" && !event.tentative && !event.dateInferred && calendarBlocksTime(event);
}

export function schedulePairs(events:ScheduleEvent[],now=new Date(),lookaheadDays=14){
 const sorted=events.filter(e=>reservesScheduleTime(e)&&validScheduleEvent(e,now,lookaheadDays)).sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt)||a.id.localeCompare(b.id));
 const pairs:Array<{first:ScheduleEvent;second:ScheduleEvent;gap:number}>=[];
 for(let i=0;i<sorted.length;i++)for(let j=i+1;j<sorted.length;j++){
  const first=sorted[i],second=sorted[j],gap=(Date.parse(second.startsAt)-Date.parse(first.endsAt))/60000;
  if(gap<0){pairs.push({first,second,gap});continue;}
  if(gap<=1440)pairs.push({first,second,gap});break;
 }
 return pairs;
}
export function scheduleRisk(first:ScheduleEvent,second:ScheduleEvent,gap:number,route?:RouteEstimate):ScheduleRisk|undefined{
 if(!reservesScheduleTime(first)||!reservesScheduleTime(second))return;
 if(gap<0)return {kind:"overlap",first,second,minutes:Math.round((Math.min(Date.parse(first.endsAt),Date.parse(second.endsAt))-Date.parse(second.startsAt))/60000)};
 // Prefer silence to speculative conflicts: only a material, checked travel shortfall warrants a heads-up.
 if(first.estimatedEnd||second.estimatedEnd)return;
 if(!physicalLocation(first.location)||!physicalLocation(second.location)||first.location.normalize("NFKC").trim().toLowerCase()===second.location.normalize("NFKC").trim().toLowerCase())return;
 if(route?.provider==="Google Routes"&&["TRANSIT","DRIVE","WALK"].includes(route.mode)&&Number.isFinite(route.minutes)&&Number.isFinite(Date.parse(route.checkedAt))&&route.minutes-gap>=10)return {kind:"travel",first,second,minutes:Math.floor(gap),route};
}
/** Recheck persisted risks as well as new candidates when the warning policy changes. */
export function scheduleRiskStillSupported(risk:ScheduleRisk){
 const gap=(Date.parse(risk.second.startsAt)-Date.parse(risk.first.endsAt))/60000;
 return scheduleRisk(risk.first,risk.second,gap,risk.route)?.kind===risk.kind;
}

export function localInstant(date:string,time:string,zone:string){
 const target=date+"T"+time+":00",naive=Date.parse(target+"Z");if(!Number.isFinite(naive))return;
 const fmt=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 const offsets=new Set<number>();
 for(const shift of [-86400000,0,86400000]){const at=naive+shift;offsets.add(Date.parse(fmt.format(new Date(at)).replace(" ","T")+"Z")-at);}
 const matches=[...offsets].map(o=>naive-o).filter(at=>fmt.format(new Date(at)).replace(" ","T")===target);
 if(matches.length===1)return new Date(matches[0]).toISOString();
}
/** One dated interval only. Missing years need message-date context and remain explicitly tentative. */
export function emailScheduleEvent(input:{id:string;version:string;title:string;body:string;receivedAt?:string},zone:string,now=new Date()):ScheduleEvent|undefined{
 const body=input.body.normalize("NFKC");
 if(/RRULE:|\b(?:every (?:week|day|monday|tuesday|wednesday|thursday|friday)|weekly|recurring)\b|毎週|每周/i.test(body))return;
 const utc=(name:string)=>new RegExp(name+":(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z").exec(body);
 if(/METHOD:CANCEL|STATUS:CANCELLED|\b(?:cancelled|canceled|rescheduled)\b|中止|キャンセル|已取消|取消通知/i.test(body))return;
 const start=utc("DTSTART"),end=utc("DTEND");let startsAt:string|undefined,endsAt:string|undefined,dateInferred=false;
 if(start&&end){
  const iso=(m:RegExpExecArray)=>m[1]+"-"+m[2]+"-"+m[3]+"T"+m[4]+":"+m[5]+":"+m[6]+"Z";startsAt=iso(start);endsAt=iso(end);
 }else{
  const months=["january","february","march","april","may","june","july","august","september","october","november","december"];
  const dates=[...body.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b|(20\d{2})年(\d{1,2})月(\d{1,2})日/g)].map(d=>({year:Number(d[1]??d[4]),month:Number(d[2]??d[5]),day:Number(d[3]??d[6])}));
  for(const d of body.matchAll(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/gi)){
   dates.push({year:d[3]?Number(d[3]):0,month:months.findIndex(m=>m.startsWith(d[1].toLowerCase().slice(0,3)))+1,day:Number(d[2])});
  }
  if(!dates.length)for(const d of body.matchAll(/(\d{1,2})月(\d{1,2})日/g))dates.push({year:0,month:Number(d[1]),day:Number(d[2])});
  const ranges=[...body.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\s*[-–—~〜～]\s*([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  if(dates.length!==1||ranges.length!==1||/\b(?:am|pm|UTC|GMT|EST|EDT|PST|PDT|JST)\b|[+-]\d{2}:\d{2}/i.test(body))return;
  const d=dates[0],r=ranges[0];
  if(!d.year){
   if(!input.receivedAt||/^(?:fw|fwd|転送|转发|轉發)\s*[:：]/i.test(input.title))return;
   const received=new Date(input.receivedAt);if(!Number.isFinite(received.getTime()))return;
   const parts=new Intl.DateTimeFormat("en",{timeZone:zone,year:"numeric",month:"numeric"}).formatToParts(received);
   d.year=Number(parts.find(p=>p.type==="year")!.value);
   if(d.month===1&&Number(parts.find(p=>p.type==="month")!.value)===12)d.year++;
   dateInferred=true;
  }
  const date=String(d.year)+"-"+String(d.month).padStart(2,"0")+"-"+String(d.day).padStart(2,"0");
  startsAt=localInstant(date,r[1].padStart(2,"0")+":"+r[2],zone);endsAt=localInstant(date,r[3].padStart(2,"0")+":"+r[4],zone);

 }
 if(!startsAt||!endsAt)return;
 const e:ScheduleEvent={id:input.id,type:"email",version:input.version,title:input.title,startsAt,endsAt,location:"",tentative:true,...(dateInferred?{dateInferred:true}:{})};
 return validScheduleEvent(e,now)?e:undefined;
}

/** A time-bound risk cannot be delivered after one of its described conflicts has ended. */
export function expiredScheduleFinding(value:unknown,now=Date.now()){
 if(!value||typeof value!=="object")return false;
 const v=value as {scheduleRisk?:boolean;scheduleRisks?:Array<{second?:{endsAt?:string}}>};
 return v.scheduleRisk===true&&Array.isArray(v.scheduleRisks)&&v.scheduleRisks.some(r=>typeof r?.second?.endsAt==="string"&&Date.parse(r.second.endsAt)<=now);
}

/** The stored invite fields the schedule scan reads (step 7c). */
export type ScheduleInvite={method:string;status:string|null;summary:string|null;starts_at:string;ends_at:string|null;all_day:boolean;rrule:string|null;location:string|null;partstat:string|null;recurrence_id:string|null};
/**
 * A parsed invite as one dated interval, in place of the DTSTART regex. Like the regex it skips
 * repeating, cancelled, all-day and open-ended events, and an invite the user declined.
 */
export function inviteScheduleEvent(input:{id:string;version:string;invite:ScheduleInvite}):ScheduleEvent|undefined{
 const i=input.invite,partstat=(i.partstat??"").toUpperCase();
 if(i.method!=="REQUEST"||(i.status??"").toUpperCase()==="CANCELLED"||partstat==="DECLINED"||i.all_day||i.rrule||!i.ends_at)return;
 const startsAt=new Date(i.starts_at),endsAt=new Date(i.ends_at);
 if(!Number.isFinite(startsAt.getTime())||!(endsAt.getTime()>startsAt.getTime()))return;
 return {type:"email",id:input.id,version:input.version,title:(i.summary??"").trim()||"Invitation",startsAt:startsAt.toISOString(),endsAt:endsAt.toISOString(),location:(i.location??"").trim(),tentative:partstat!=="ACCEPTED"};
}
