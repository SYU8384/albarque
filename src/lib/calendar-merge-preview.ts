import type { AnalysisOccurrence } from "./calendar-consistency";
export type MergeDetail = { kind:"seat"|"ticket"|"preparation"|"reference"|"other"; text:string; sourceId:string; quote:string };
export type CalendarMergePreview = {
  title:string; retainedId:string; startsAt:string; endsAt?:string; allDay:boolean; location:string;
  details:MergeDetail[]; notes:string; links:string[]; reminders?:unknown; estimatedEnd:boolean; removedIds:string[]; conflictingSeating?:boolean;
};
export function mergeReminderMinutes(reminders:unknown):number|undefined {
  if(!reminders||typeof reminders!=="object")return;
  const r=reminders as {minutes?:number;useDefault?:boolean;overrides?:Array<{method?:string;minutes?:number}>};
  if(typeof r.minutes==="number")return r.minutes;
  if(r.useDefault===false&&r.overrides?.length===1&&r.overrides[0].method==="popup")return r.overrides[0].minutes;
}
export function mergeReminders(events:AnalysisOccurrence[],retained:AnalysisOccurrence):unknown {
  const explicit=events.filter(e=>mergeReminderMinutes(e.reminders)!==undefined);
  const minutes=[...new Set(explicit.map(e=>mergeReminderMinutes(e.reminders)))];
  if(minutes.length!==1)return retained.reminders;
  const value=minutes[0]!;
  return retained.id.startsWith("google:")?{useDefault:false,overrides:[{method:"popup",minutes:value}]}:{minutes:value};
}export function sameMergeReminders(left:unknown,right:unknown):boolean {
 const normalize=(value:unknown)=>{
  if(!value||typeof value!=="object")return value;
  const r=value as {minutes?:number|null;useDefault?:boolean;overrides?:Array<{method?:string;minutes?:number}>};
  if(Object.hasOwn(r,"minutes"))return {minutes:r.minutes};
  return {useDefault:r.useDefault===true,overrides:(r.overrides??[]).map(item=>({method:item.method,minutes:item.minutes})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))};
 };
 return JSON.stringify(normalize(left))===JSON.stringify(normalize(right));
}