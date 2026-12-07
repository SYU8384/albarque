import type { ConnectedAssessmentLease } from "./connected-assessment-lease";
import { createHash } from "node:crypto";
import { compareCalendarColors, compareCalendarEvents, occurrenceFromDocument, type CalendarComparison } from "@/lib/calendar-consistency";
import { updatesMode, type UpdateEvidenceSource } from "@/lib/updates-policy";
import { connectedSettings, documentSource, getConnectedUpdateSource, updateData, type ConnectedSettings } from "./connected-update-source";
import { calendarUpdateWording } from "./calendar-update-wording";
import { canReviewBuiltInCalendarScheme, loadCalendarScheme } from "./calendar-scheme-store";
import { canRunAiJob } from "./ai-capabilities";
import { listGoogleCalendarEvents } from "./google-calendar";
import { supersedeMatchedTravelReviewPackets } from "./review-store";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";
import { createSupabaseAdmin } from "./supabase-admin";
type DB = ReturnType<typeof createSupabaseAdmin>;
type Stored = { calendarComparison: CalendarComparison; comparisonSources: UpdateEvidenceSource[]; situationKey: string; fingerprint: string };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function scanCalendarConsistency(s: ConnectedSettings, db: DB, now = new Date()) {
  if (s.paused || !s.connected_preferences.sources.includes("calendar") || !await canRunAiJob(s.user_id,now.toISOString(),db)) return;
  const workflow=await updateData<{paused_at:string|null}>(db.from("llm_automatic_workflows").select("paused_at").eq("user_id",s.user_id).eq("workflow","chat:email_summary").maybeSingle());
  if(workflow?.paused_at)return;
  const [local,cached,saved] = await Promise.all([
    updateData(db.from("workspace_calendar_items").select("id").eq("user_id",s.user_id)
      .gte("starts_at",new Date(now.getTime()-86400000).toISOString()).lte("starts_at",new Date(now.getTime()+45*86400000).toISOString()).order("starts_at").limit(251)),
    updateData(db.from("manager_update_calendar_cache").select("id").eq("user_id",s.user_id).eq("active",true).like("id","google:%").limit(251)),
    loadCalendarScheme(s.user_id),
  ]);
  if ((local?.length??0)>250 || (cached?.length??0)>250) return;
  const ids=[...new Set([...(local??[]),...(cached??[])].map(row=>String(row.id)))];
  const sources: NonNullable<Awaited<ReturnType<typeof getConnectedUpdateSource>>>[]=[];
  for(let offset=0;offset<ids.length;offset+=12){
    const batch=await Promise.all(ids.slice(offset,offset+12).map(id=>getConnectedUpdateSource(s.user_id,"calendar",id,db)));
    sources.push(...batch.filter(source=>source!==null));
  }
  const occurrences = sources.map(source=>occurrenceFromDocument(source.id,source.version,source.document));
  // Google private labels and inherited calendar colors can override colorId. Read actual provider colors before proposing a correction.
  let colorOccurrences = occurrences;
  let palette = DEFAULT_GOOGLE_EVENT_COLORS;
  if (occurrences.some(event=>event.id.startsWith("google:") || event.externalId)) {
    const provider=await listGoogleCalendarEvents(s.user_id,new Date(now.getTime()-86400000).toISOString(),new Date(now.getTime()+45*86400000).toISOString()).catch(()=>null);
    palette=provider?.eventColors ?? DEFAULT_GOOGLE_EVENT_COLORS;
    colorOccurrences=occurrences.filter(event=>!(event.id.startsWith("google:") || event.externalId) || provider?.connected && provider.events.some(remote=>"google:"+remote.id===event.id || remote.id===event.externalId)).map(event=>{
      const remote=provider?.events.find(remote=>"google:"+remote.id===event.id || remote.id===event.externalId);
      return remote ? {...event, title:remote.title, startsAt:remote.startsAt, endsAt:remote.endsAt,
        allDay:remote.allDay, displayColor:remote.displayColor,privateLabelId:remote.privateLabelId} : event;
    });
    await supersedeMatchedTravelReviewPackets(s.user_id, colorOccurrences.filter(event => !event.declined && !event.seriesId), s.time_zone, db);
  }
  const comparisons = [...compareCalendarEvents(occurrences,s.time_zone,saved), ...compareCalendarColors(colorOccurrences,saved,palette,canReviewBuiltInCalendarScheme(s.user_id))]
    .filter(comparison=>comparison.events.length<=8&&comparison.events.some(event=>Date.parse(event.endsAt??event.startsAt)>now.getTime()));
  for (const comparison of comparisons.slice(0,12)) {
    const refs = comparison.events.map(event=>documentSource(sources.find(source=>source.id===event.id)!));
    const stored: Stored = {calendarComparison:comparison,comparisonSources:refs,situationKey:comparison.key,
      fingerprint:hash([comparison,s.time_zone,s.locale,s.connected_preferences.languageMode,s.connected_preferences.language])};
    const anchor = sources.find(source=>source.id===comparison.events.map(event=>event.id).sort()[0])!;
    await updateData(db.from("manager_update_candidates").upsert({
      user_id:s.user_id,source_type:"calendar",source_id:anchor.id,version:anchor.version,
      temporal_key:"consistency:v1:"+stored.fingerprint,priority:60,assessment:stored,
    },{onConflict:"user_id,source_type,source_id,version,temporal_key",ignoreDuplicates:true}));
  }
  // Only complete, current evidence can resolve a comparison. Missing cache rows are not proof.
  const active = await updateData<Array<{id:string;assessment:Stored}>>(db.from("manager_update_findings")
    .select("id,assessment").eq("user_id",s.user_id).eq("shadow",updatesMode()!=="on").is("dismissed_at",null)
    .not("assessment->calendarComparison","is",null).limit(100));
  for (const finding of active??[]) {
    if (comparisons.some(comparison=>comparison.key===finding.assessment.situationKey)) continue;
    const previous = finding.assessment.calendarComparison;
    if (!previous) continue;
    if(previous.kind === "color" && previous.events.some(event=>(event.id.startsWith("google:") || event.externalId) && !colorOccurrences.some(current=>current.id===event.id)))continue;
    const allPresent = previous.events.every(event=>sources.some(source=>source.id===event.id));
    if (allPresent) await updateData(db.from("manager_update_findings").update({dismissed_at:now.toISOString(),dismissal_reason:"resolved"})
      .eq("user_id",s.user_id).eq("id",finding.id).is("dismissed_at",null));
  }
}

export async function finishCalendarConsistency(c:{id:string;user_id:string;lease_token:string;created_at:string;assessment?:unknown},db:DB,lease?:ConnectedAssessmentLease) {
  const stored = c.assessment as Stored;
  if (!stored?.calendarComparison || !Array.isArray(stored.comparisonSources)) throw new Error("UPDATES_INVALID_ASSESSMENT");
  const s = await connectedSettings(c.user_id,db);
  const current = async () => {
    const latest = await connectedSettings(c.user_id,db);
    const workflow=await updateData<{paused_at:string|null}>(db.from("llm_automatic_workflows").select("paused_at").eq("user_id",c.user_id).eq("workflow","chat:email_summary").maybeSingle());
    if(workflow?.paused_at)throw new Error("LLM_BLOCKED: automatic_paused");
    if (latest.paused || !latest.connected_preferences.sources.includes("calendar") || !await canRunAiJob(c.user_id,c.created_at,db))
      throw new Error("UPDATES_EVIDENCE_CHANGED");
    for (const ref of stored.comparisonSources) {
      const fresh = await getConnectedUpdateSource(c.user_id,"calendar",ref.id,db);
      if (!fresh || fresh.version!==ref.version) throw new Error("UPDATES_EVIDENCE_CHANGED");
    }
    const saved = await loadCalendarScheme(c.user_id);
    if (stored.calendarComparison.kind === "color" && saved.source === "default" && !canReviewBuiltInCalendarScheme(c.user_id))
      throw new Error("UPDATES_EVIDENCE_CHANGED");
    if ((saved.version??saved.legacyVersion)!==stored.calendarComparison.schemeVersion) throw new Error("UPDATES_EVIDENCE_CHANGED");
    if (stored.calendarComparison.events.every(event=>Date.parse(event.endsAt??event.startsAt)<=Date.now()))
      throw new Error("UPDATES_EVIDENCE_CHANGED");
  };
  await current();
  const wording = await calendarUpdateWording(c.user_id,c.id,s,{comparison:stored.calendarComparison,
    colorAdvice: stored.calendarComparison.kind === "color"
      ? "This event's stored color differs from its matched calendar category. Explain the category and matched keyword. Offer approval to use the scheme color or keep the existing color. An explicit color may be intentional; never imply it has already changed. This is not a duplicate or a merge."
      : "An explicit provider color has unknown manual provenance. Explain the saved category, preserve intentional overrides, and never call an unmatched fallback the correct category."},current,lease);
  lease?.signal.throwIfAborted();
  await updateData(db.rpc("om_finish_connected_update",{
    p_id:c.id,p_token:c.lease_token,p_assessment:{...stored,...wording,decision:"surface",reason:stored.calendarComparison.kind === "color" ? "calendar_color" : "calendar_duplicate",urgent:false,confidence:1,importance:{category:"commitment",consequence:wording.significance,evidence:wording.summary,situationKey:stored.situationKey,changeKey:stored.fingerprint}},
    p_sources:stored.comparisonSources,p_shadow:updatesMode()!=="on",p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true",
  }));
}
