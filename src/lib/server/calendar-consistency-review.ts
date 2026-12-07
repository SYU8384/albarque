import { stableHash } from "./automatic-inference";
import { sameMergeReminders,type CalendarMergePreview } from "@/lib/calendar-merge-preview";
import { generateCalendarMergePreview } from "./calendar-merge-preview";
import { listGoogleCalendarEvents, type GoogleCalendarResult } from "./google-calendar";
import { compareCalendarColors, compareCalendarEvents, type CalendarComparison } from "@/lib/calendar-consistency";
import { canReviewBuiltInCalendarScheme, loadCalendarScheme } from "./calendar-scheme-store";
import { analysisDigest, CalendarAnalysisError, patchAnalysisEvent, readAnalysisEvent, removeAnalysisEvent } from "./calendar-analysis-events";
import { createSupabaseAdmin } from "./supabase-admin";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";
import { updateData } from "./connected-update-source";
type DB=ReturnType<typeof createSupabaseAdmin>;
export async function calendarConsistencyReview(userId:string,findingId:string,db:DB=createSupabaseAdmin()){
  const finding=await updateData<{assessment:{calendarComparison?:CalendarComparison};dismissed_at:string|null;dismissal_reason?:string}>(db.from("manager_update_findings")
    .select("assessment,dismissed_at,dismissal_reason").eq("user_id",userId).eq("id",findingId).maybeSingle());
  if(!finding?.assessment.calendarComparison)throw new CalendarAnalysisError("Calendar review not found.",404);
  const original=finding.assessment.calendarComparison;
  if(finding.dismissed_at)return {comparison:original,revision:"",dismissed:true,resolution:finding.dismissal_reason==="manual"?(original.kind === "color" ? "color_kept" : "kept_both"):"resolved"};
  const [events,saved]=await Promise.all([Promise.all(original.events.map(event=>readAnalysisEvent(userId,event.id,db))),loadCalendarScheme(userId)]);
  let palette = DEFAULT_GOOGLE_EVENT_COLORS;
  let provider: GoogleCalendarResult | null = null;
  if(events.some(event=>event.id.startsWith("google:")||event.externalId)){
    const starts=events.map(event=>Date.parse(event.startsAt)).filter(Number.isFinite);
    if (!starts.length && original.kind === "color")
      throw new CalendarAnalysisError("Google Calendar colors could not be verified. Try again.",502);
    if(starts.length){
      provider=await listGoogleCalendarEvents(userId,new Date(Math.min(...starts)-86400000).toISOString(),new Date(Math.max(...starts)+2*86400000).toISOString()).catch(()=>null);
      palette=provider?.eventColors ?? DEFAULT_GOOGLE_EVENT_COLORS;
      const providerEvents = provider?.events ?? [];
      if(provider?.connected)for(const event of events){
        const actual=providerEvents.find(remote=>"google:"+remote.id===event.id||event.externalId===remote.id);
        if(actual){event.privateLabelId=actual.privateLabelId;event.displayColor=actual.displayColor;event.displayColorName=provider.eventColors.find(color=>color.background.toLowerCase()===actual.displayColor.toLowerCase())?.name;
        }
      }
      if(original.kind === "color" && (!provider?.connected || events.some(event=>(event.id.startsWith("google:")||event.externalId)&&!providerEvents.some(remote=>"google:"+remote.id===event.id||event.externalId===remote.id))))
        throw new CalendarAnalysisError("Google Calendar colors could not be verified. Try again.",502);
    }
  }
  const comparison = original.kind === "color" ? compareCalendarColors(events,saved,palette,canReviewBuiltInCalendarScheme(userId))[0]
    : compareCalendarEvents(events,(await updateData<{time_zone:string}>(db.from("manager_proactive_settings").select("time_zone").eq("user_id",userId).maybeSingle()))?.time_zone??"UTC",saved)[0];
  if (!comparison && original.kind === "color") {
    return { comparison: { ...original, events }, revision: "", dismissed: true, resolution: "color_no_change" };
  }
  if(!comparison||comparison.events.length!==original.events.length)throw new CalendarAnalysisError("The events changed. Ask your Manager to check them again.");
  if (comparison.kind === "color" && provider?.connected) {
    const event = comparison.events[0];
    const color = palette.find(option => option.id === comparison.suggestedColorId);
    const legacyColor = /^(?:[1-9]|10|11)$/.test(color?.id ?? "");
    const needsLabel = event.eventType !== "fromGmail" && (Boolean(event.privateLabelId) || !legacyColor);
    if (needsLabel && color) {
      const modern = DEFAULT_GOOGLE_EVENT_COLORS.find(option => option.id === color.id);
      const choices = (provider.eventLabels ?? []).filter(label =>
        [color.background, modern?.background].some(hex => hex?.toLowerCase() === label.backgroundColor.toLowerCase()));
      const named = choices.filter(label => label.name?.trim().toLowerCase() === color.name.toLowerCase());
      const candidates = named.length ? named : choices.filter(label => !label.name?.trim());
      if (candidates.length === 1) {
        comparison.suggestedGoogleLabelId = candidates[0].id;
        comparison.suggestedColor = candidates[0].backgroundColor;
      }
    }
    event.canEdit = Boolean((event.canEditColor ?? event.canEdit) && provider.labelAssignmentsVerified !== false &&
      (event.eventType === "fromGmail" ? legacyColor : !needsLabel || comparison.suggestedGoogleLabelId));
  }
  return {comparison,revision:analysisDigest([comparison,saved.scheme]),dismissed:Boolean(finding.dismissed_at)};
}

export async function applyCalendarColor(userId:string,id:string,input:{action?:unknown;revision?:unknown},db:DB=createSupabaseAdmin()) {
  if (!["apply_color","keep_color"].includes(String(input.action)) || typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision))
    throw new CalendarAnalysisError("Review the color proposal first.",400);
  const operationId="color-review:v1:"+analysisDigest([id,input.revision,input.action]);
  const previous=await updateData<{payload:{status:string}}>(db.from("manager_update_calendar_cache").select("payload").eq("user_id",userId).eq("id",operationId).maybeSingle());
  if(previous)return previous.payload;
  const review=await calendarConsistencyReview(userId,id,db);
  if(review.dismissed || review.comparison.kind !== "color" || review.revision !== input.revision)
    throw new CalendarAnalysisError("The event or saved scheme changed. Review the latest color proposal.");
  const event=review.comparison.events[0],colorId=review.comparison.suggestedColorId;
  if(input.action === "apply_color" && (!event.canEdit || !colorId))throw new CalendarAnalysisError("Review this color in its original calendar.",422);
  // One decision per revision, including competing Keep/Apply requests. Never retry an uncertain provider write.
  const decisionId="color-decision:v1:"+analysisDigest([id,input.revision]);
  const claim=await db.from("manager_update_calendar_cache").insert({user_id:userId,id:decisionId,active:false,payload:{status:"running"},fetched_at:new Date().toISOString()});
  if(claim.error){if(claim.error.code==="23505")throw new CalendarAnalysisError("This color proposal already has a decision. Reload the review.");throw new Error(claim.error.message);}
  try {
    const fresh=await calendarConsistencyReview(userId,id,db);
    if(fresh.dismissed || fresh.revision !== input.revision)throw new CalendarAnalysisError("The event or saved scheme changed. Review it again.");
    if(input.action === "apply_color") {
      const labelId = review.comparison.suggestedGoogleLabelId;
      await patchAnalysisEvent(userId,event,{notes:event.notes,colorId,colorOnly:true,...(labelId ? { labelId } : {})},db);
    }
    const status=input.action === "apply_color" ? "color_applied" : "color_kept";
    await updateData(db.from("manager_update_findings").update({dismissed_at:new Date().toISOString(),dismissal_reason:input.action === "keep_color" ? "manual" : "resolved"}).eq("user_id",userId).eq("id",id).is("dismissed_at",null));
    await updateData(db.from("manager_update_calendar_cache").upsert({user_id:userId,id:operationId,active:false,payload:{status},fetched_at:new Date().toISOString()},{onConflict:"user_id,id"}));
    return {status};
  } catch(error) {
    await updateData(db.from("manager_update_calendar_cache").upsert({user_id:userId,id:operationId,active:false,payload:{status:"unverified"},fetched_at:new Date().toISOString()},{onConflict:"user_id,id"}));
    throw error;
  }
}
type PreparedMerge={revision:string;preview:CalendarMergePreview;previewRevision:string};
export async function prepareCalendarMerge(userId:string,id:string,locale="en",db:DB=createSupabaseAdmin()){
  if(!["en","ja","zh-CN"].includes(locale))throw new CalendarAnalysisError("Invalid preview language.",400);
  const review=await calendarConsistencyReview(userId,id,db);
  if(review.dismissed)return review;
  if(review.comparison.kind === "color")throw new CalendarAnalysisError("Use the color proposal review.",400);
  const key="merge-preview:v1:"+analysisDigest([id,review.revision,locale]);
  const cached=await updateData<{payload:PreparedMerge}>(db.from("manager_update_calendar_cache").select("payload").eq("user_id",userId).eq("id",key).maybeSingle());
  if(cached?.payload.revision===review.revision)return {...review,...cached.payload,previewKey:key};
  const current=async()=>{const fresh=await calendarConsistencyReview(userId,id,db);if(fresh.dismissed||fresh.revision!==review.revision)throw new CalendarAnalysisError("The events changed. Prepare a new preview.");};
  const preview=await generateCalendarMergePreview(userId,review.comparison,review.revision,locale,current);
  await current();
  const payload={revision:review.revision,preview,previewRevision:stableHash(preview)};
  // The first prepared result wins concurrent requests. Confirmation always uses that stored result.
  await updateData(db.from("manager_update_calendar_cache").upsert({user_id:userId,id:key,active:false,payload,fetched_at:new Date().toISOString()},{onConflict:"user_id,id",ignoreDuplicates:true}));
  const stored=await updateData<{payload:PreparedMerge}>(db.from("manager_update_calendar_cache").select("payload").eq("user_id",userId).eq("id",key).maybeSingle());
  if(!stored?.payload)throw new CalendarAnalysisError("The preview could not be saved. No events have changed.",503);
  return {...review,...stored.payload,previewKey:key};
}
type Approval={revision?:unknown;retainedId?:unknown;applyColor?:unknown;acknowledgeReminders?:unknown;action?:unknown;previewKey?:unknown;previewRevision?:unknown};
export async function applyCalendarConsistency(userId:string,id:string,input:Approval,db:DB=createSupabaseAdmin()){
  if(input.action==="keep_both"){
    const found=await updateData<{id:string}>(db.from("manager_update_findings").select("id").eq("user_id",userId).eq("id",id).not("assessment->calendarComparison","is",null).maybeSingle());
    if(!found)throw new CalendarAnalysisError("Calendar review not found.",404);
    await updateData(db.from("manager_update_findings").update({dismissed_at:new Date().toISOString(),dismissal_reason:"manual"}).eq("user_id",userId).eq("id",id));
    return {status:"kept_both" as const};
  }
  if(input.action!=="apply"||typeof input.revision!=="string"||!/^[a-f0-9]{64}$/.test(input.revision)||typeof input.retainedId!=="string"||
    input.applyColor!==false||typeof input.acknowledgeReminders!=="boolean"||typeof input.previewKey!=="string"||!/^merge-preview:v1:[a-f0-9]{64}$/.test(input.previewKey)||typeof input.previewRevision!=="string")throw new CalendarAnalysisError("Review the proposed changes first.",400);
  const operationId="cleanup:"+analysisDigest([id,input.revision,input.retainedId,input.applyColor,input.previewRevision]);
  const previous=await updateData<{payload:Record<string,unknown>}>(db.from("manager_update_calendar_cache").select("payload").eq("user_id",userId).eq("id",operationId).maybeSingle());
  if(previous)return previous.payload;
  const review=await calendarConsistencyReview(userId,id,db);
  if(review.dismissed||review.revision!==input.revision)throw new CalendarAnalysisError("The events changed. Review the latest comparison.");
  const prepared=await updateData<{payload:PreparedMerge}>(db.from("manager_update_calendar_cache").select("payload").eq("user_id",userId).eq("id",input.previewKey).maybeSingle());
  if(!prepared||prepared.payload.revision!==review.revision||prepared.payload.previewRevision!==input.previewRevision||stableHash(prepared.payload.preview)!==input.previewRevision)throw new CalendarAnalysisError("Prepare and review the combined event before confirming.");
  const preview=prepared.payload.preview;
  if(preview.conflictingSeating)throw new CalendarAnalysisError("The seating details conflict. Revise the preview before combining.",422);
  if(preview.retainedId!==input.retainedId)throw new CalendarAnalysisError("Choose one of the reviewed events.",400);
  const comparison=review.comparison,retained=comparison.events.find(event=>event.id===preview.retainedId);
  if(!retained)throw new CalendarAnalysisError("Choose one of the reviewed events.",400);
  if(comparison.warnings.includes("different_reminders")&&!input.acknowledgeReminders)throw new CalendarAnalysisError("Confirm that the retained event's reminders should be used.",400);
  const extras=comparison.events.filter(event=>event.id!==retained.id);
  if(!retained.canEdit||extras.some(event=>!event.canDelete))throw new CalendarAnalysisError("Some changes need the original calendar. Use the event links to review them.",422);
  if(preview.notes.length>8000)throw new CalendarAnalysisError("These notes need a manual review before cleanup.",422);
  const claim=await db.from("manager_update_calendar_cache").insert({user_id:userId,id:operationId,active:false,
    payload:{status:"running",retainedId:retained.id,removedIds:[],before:comparison.events},fetched_at:new Date().toISOString()});
  if(claim.error){if(claim.error.code==="23505")return {status:"running"};throw new Error(claim.error.message);}
  const removedIds:string[]=[];
  let saved=false;
  try{
    await patchAnalysisEvent(userId,retained,{notes:preview.notes,title:preview.title,reminders:preview.reminders},db);
    saved=true;
    for(const extra of extras){
      const retainedNow=await readAnalysisEvent(userId,retained.id,db);
      if(retainedNow.notes!==preview.notes||retainedNow.title!==preview.title||retainedNow.startsAt!==preview.startsAt||retainedNow.endsAt!==preview.endsAt||retainedNow.location!==preview.location||!sameMergeReminders(retainedNow.reminders,preview.reminders))throw new CalendarAnalysisError("The retained event changed after saving. No further copy was removed.");
      const fresh=await readAnalysisEvent(userId,extra.id,db);
      if(fresh.version!==extra.version)throw new CalendarAnalysisError("An extra copy changed. It was not removed.");
      await removeAnalysisEvent(userId,fresh,db);removedIds.push(extra.id);
      await updateData(db.from("manager_update_calendar_cache").update({payload:{status:"running",retainedId:retained.id,removedIds,before:comparison.events}}).eq("user_id",userId).eq("id",operationId));
    }
    await updateData(db.from("manager_update_findings").update({dismissed_at:new Date().toISOString(),dismissal_reason:"resolved"}).eq("user_id",userId).eq("id",id));
    const outcome={status:"completed",retainedId:retained.id,removedIds};
    await updateData(db.from("manager_update_calendar_cache").update({payload:{...outcome,before:comparison.events}}).eq("user_id",userId).eq("id",operationId));
    return outcome;
  }catch(error){
    // Never repeat a provider mutation whose response was lost. A new review must reconcile actual state.
    const outcome={status:saved?"partial":"unverified",retainedId:retained.id,removedIds,
      message:error instanceof CalendarAnalysisError?error.message:"The result could not be confirmed. Check the calendar before trying again."};
    await updateData(db.from("manager_update_calendar_cache").update({payload:{...outcome,before:comparison.events}}).eq("user_id",userId).eq("id",operationId));
    return outcome;
  }
}
