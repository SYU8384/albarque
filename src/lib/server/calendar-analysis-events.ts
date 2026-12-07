import { mergeReminderMinutes,sameMergeReminders } from "@/lib/calendar-merge-preview";
import { createHash } from "node:crypto";
import { occurrenceFromDocument, type AnalysisOccurrence } from "@/lib/calendar-consistency";
import { getGoogleCalendarAccessToken } from "./calendar-connector";
import { GOOGLE_CALENDAR_EVENTS_URL } from "./google-calendar-sync";
import { createSupabaseAdmin } from "./supabase-admin";
import { updateData } from "./connected-update-source";
export const analysisDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type DB=ReturnType<typeof createSupabaseAdmin>;
export class CalendarAnalysisError extends Error { constructor(message:string,readonly status=409){super(message);} }
export async function readAnalysisEvent(userId:string,id:string,db:DB):Promise<AnalysisOccurrence> {
  if(id.startsWith("google:")){
    const rawId=id.slice(7);
    if(!/^[a-z0-9][a-z0-9_.@-]{0,1023}$/i.test(rawId))throw new CalendarAnalysisError("Invalid event.",400);
    const token=await getGoogleCalendarAccessToken(userId);
    if(!token)throw new CalendarAnalysisError("Reconnect Google Calendar.",422);
    const response=await fetch(GOOGLE_CALENDAR_EVENTS_URL+"/"+encodeURIComponent(rawId),{headers:{authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new CalendarAnalysisError(response.status===404||response.status===410?"The event no longer exists.":"Google Calendar could not be checked.",response.status===404?404:502);
    const e=await response.json();
    if(e.id!==rawId||e.status==="cancelled"||!e.etag)throw new CalendarAnalysisError("The event changed. Review it again.");
    const document={title:e.summary??"",starts_at:e.start?.dateTime??e.start?.date,ends_at:e.end?.dateTime??e.end?.date,
      all_day:Boolean(e.start?.date),location:e.location??"",description:e.description??"",color_id:e.colorId,
      reminders:e.reminders,event_type:e.eventType,etag:e.etag,html_link:e.htmlLink,series_id:e.recurringEventId,
      organizer:e.organizer?.email,response_status:e.attendees?.find((a:{self?:boolean})=>a.self)?.responseStatus,
      transparency:e.transparency,external_event_id:e.extendedProperties?.private?.albarqueCalendarItemId,
      can_edit:Boolean(!e.locked&&(!e.eventType||e.eventType==="default")&&!e.recurringEventId&&!e.recurrence?.length&&e.organizer?.self&&!e.attendees?.some((a:{self?:boolean})=>!a.self)),
      can_delete:Boolean(!e.locked&&(!e.eventType||["default","fromGmail"].includes(e.eventType))&&!e.recurringEventId&&!e.recurrence?.length&&e.organizer?.self&&!e.attendees?.some((a:{self?:boolean})=>!a.self))};
    const canEditColor = Boolean((!e.eventType || ["default", "fromGmail"].includes(e.eventType)) && !e.recurringEventId && !e.recurrence?.length &&
      (e.organizer?.self || e.privateCopy || e.attendees?.some((attendee: {self?: boolean; responseStatus?: string}) =>
        attendee.self && attendee.responseStatus !== "declined")));
    return {...occurrenceFromDocument(id,String(e.etag),document),canEditColor};
  }
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))throw new CalendarAnalysisError("Invalid event.",400);
  const row=await updateData<Record<string,unknown>>(db.from("workspace_calendar_items").select("*").eq("user_id",userId).eq("id",id).maybeSingle());
  if(!row)throw new CalendarAnalysisError("The event no longer exists.",404);
    let canEdit=true,canEditColor=true,htmlLink:string|undefined,externalVersion:string|undefined;
  if(typeof row.external_event_id==="string"){
    try{const remote=await readAnalysisEvent(userId,"google:"+row.external_event_id,db);canEdit=Boolean(remote.canEdit);canEditColor=Boolean(remote.canEditColor);htmlLink=remote.htmlLink;externalVersion=remote.version;}
    catch{canEdit=false;canEditColor=false;htmlLink="https://calendar.google.com/calendar/r";}
  }
  return {...occurrenceFromDocument(id,analysisDigest(row),row),canEdit,canEditColor,canDelete:!row.external_event_id,...(htmlLink?{htmlLink}:{}),...(externalVersion?{externalVersion}:{})};
}
export async function patchAnalysisEvent(userId:string,event:AnalysisOccurrence,patch:{notes:string;colorId?:string;colorOnly?:true;labelId?:string;title?:string;reminders?:unknown},db:DB){
  const remote=event.externalId&&!event.id.startsWith("google:")?await readAnalysisEvent(userId,"google:"+event.externalId,db):undefined;
  if(remote&&!(patch.colorOnly ? remote.canEditColor : remote.canEdit))throw new CalendarAnalysisError("This shared event needs review in its original calendar.",422);
  if (patch.labelId && !patch.colorOnly) throw new CalendarAnalysisError("Review a color-only change.",400);
  if(patch.colorOnly && (!patch.colorId || patch.title!==undefined || patch.reminders!==undefined))throw new CalendarAnalysisError("Review a color-only change.",400);
  if(patch.colorOnly && remote && remote.version!==event.externalVersion)throw new CalendarAnalysisError("The Google Calendar event changed. Review its color again.");
  if(!(patch.colorOnly ? event.canEditColor ?? event.canEdit : event.canEdit))throw new CalendarAnalysisError("Review this event in its calendar.");
  if(event.id.startsWith("google:")){
    const token=await getGoogleCalendarAccessToken(userId);if(!token)throw new CalendarAnalysisError("Reconnect Google Calendar.",422);
    const url = new URL(GOOGLE_CALENDAR_EVENTS_URL + "/" + encodeURIComponent(event.id.slice(7)));
    url.searchParams.set("sendUpdates", "none");
    if (patch.labelId) url.searchParams.set("eventLabelVersion", "1");
    const response=await fetch(url.toString(),{
      method:"PATCH",headers:{authorization:"Bearer "+token,"content-type":"application/json","if-match":event.etag!},
      body:JSON.stringify({...(!patch.colorOnly?{description:patch.notes}:{}),...(patch.title!==undefined?{summary:patch.title}:{}),...(patch.reminders!==undefined?{reminders:patch.reminders}:{}),...(patch.labelId ? { eventLabelId: patch.labelId } : patch.colorId ? {colorId:patch.colorId} : {})}),redirect:"error",signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new CalendarAnalysisError("The retained event could not be updated. Nothing has been removed.",response.status===412?409:502);
    if (patch.labelId) {
      url.searchParams.delete("sendUpdates");
      url.searchParams.set("fields", "id,eventLabelId");
      const check = await fetch(url.toString(), {headers:{authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
      const saved = check.ok ? await check.json() : null;
      if (saved?.id !== event.id.slice(7) || saved?.eventLabelId !== patch.labelId)
        throw new CalendarAnalysisError("The Google Calendar color could not be verified.",502);
      return;
    }
  }else{
    const row=await updateData<Record<string,unknown>>(db.from("workspace_calendar_items").select("*").eq("user_id",userId).eq("id",event.id).maybeSingle());
    if(!row||analysisDigest(row)!==event.version)throw new CalendarAnalysisError("The event changed. Review it again.");
    if (patch.colorOnly && remote) await patchAnalysisEvent(userId,remote,{...patch,notes:remote.notes},db);
    const result=await updateData<Array<{id:string}>>(db.from("workspace_calendar_items")
      .update({...(!patch.colorOnly?{notes:patch.notes}:{}),...(patch.title!==undefined?{title:patch.title}:{}),...(patch.reminders!==undefined?{reminder_minutes:mergeReminderMinutes(patch.reminders)??null}:{}),...(patch.colorId?{color_id:patch.colorId}:{}),updated_at:new Date().toISOString()})
      .eq("user_id",userId).eq("id",event.id).eq("updated_at",row.updated_at as string).select("id"));
    if(!result?.length)throw new CalendarAnalysisError("The event changed. Review it again.");
    if(event.externalId && !patch.colorOnly){
      const {syncAlbarqueCalendarItemToGoogle}=await import("./google-calendar");
      if((await syncAlbarqueCalendarItemToGoogle(userId,event.id)).status!=="synced")throw new CalendarAnalysisError("Saved in Albarque; Google sync is incomplete. Nothing has been removed.",502);
    }
  }
  const verified=await readAnalysisEvent(userId,event.id,db);
  if(verified.notes!==patch.notes||patch.title!==undefined&&verified.title!==patch.title||patch.reminders!==undefined&&!sameMergeReminders(verified.reminders,patch.reminders)||patch.colorId&&verified.colorId!==patch.colorId)throw new CalendarAnalysisError("The retained details could not be verified. Nothing has been removed.",502);
}
export async function removeAnalysisEvent(userId:string,event:AnalysisOccurrence,db:DB){
  if(!event.canDelete)throw new CalendarAnalysisError("Remove this copy in its original calendar.");
  if(event.id.startsWith("google:")){
    const token=await getGoogleCalendarAccessToken(userId);if(!token)throw new CalendarAnalysisError("Reconnect Google Calendar.",422);
    const response=await fetch(GOOGLE_CALENDAR_EVENTS_URL+"/"+encodeURIComponent(event.id.slice(7))+"?sendUpdates=none",{
      method:"DELETE",headers:{authorization:"Bearer "+token,"if-match":event.etag!},redirect:"error",signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new CalendarAnalysisError("The extra copy could not be removed. The retained event is saved.",response.status===412?409:502);
  }else{
    const row=await updateData<Record<string,unknown>>(db.from("workspace_calendar_items").select("*").eq("user_id",userId).eq("id",event.id).maybeSingle());
    if(!row||analysisDigest(row)!==event.version)throw new CalendarAnalysisError("The extra copy changed; it was not removed.");
    const deleted=await updateData<Array<{id:string}>>(db.from("workspace_calendar_items").delete()
      .eq("user_id",userId).eq("id",event.id).eq("updated_at",row.updated_at as string).select("id"));
    if(!deleted?.length)throw new CalendarAnalysisError("The extra copy changed; it was not removed.");
  }
}
