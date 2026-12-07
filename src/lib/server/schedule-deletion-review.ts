import { analysisDigest, CalendarAnalysisError } from "./calendar-analysis-events";
import { getGoogleCalendarAccessToken } from "./calendar-connector";
import { GOOGLE_CALENDAR_EVENTS_URL } from "./google-calendar-sync";
import { evidencePacketCurrent, retrieveEmailEvidence, type EmailEvidenceRevision } from "./email-evidence";
import { createSupabaseAdmin } from "./supabase-admin";
import { getConnectedUpdateSource, updateData } from "./connected-update-source";
import { scheduleEvidenceAttachments, type ScheduleDeletionProposal } from "@/lib/schedule-deletion-proposals";
import { loadReviewAttachments } from "./sent-review-attachments";
import { allRemoved, scheduleRemovalClaimId, scheduleRemovals, withRemovals } from "./schedule-removals";

type DB = ReturnType<typeof createSupabaseAdmin>;
type Finding = { dismissed_at: string | null; assessment: { calendarReview?: boolean; reviewDeletionProposals?: ScheduleDeletionProposal[]; emailEvidence?: EmailEvidenceRevision; reviewAttachmentChecks?: Array<{messageId:string;attachments:Array<{id:string;sha256:string}>;complete:boolean}>; reviewRetrieval?: {query:string;seedIds:string[];fingerprint:string;calendarReview?:true} }; sources: Array<{id:string;version:string;type:string}> };
async function savedFinding(userId:string, id:string, db:DB) {
  const finding = await updateData<Finding>(db.from("manager_update_findings").select("assessment,sources,dismissed_at").eq("user_id",userId).eq("id",id).maybeSingle());
  if (!finding || finding.dismissed_at || !finding.assessment.calendarReview || !finding.assessment.emailEvidence || !Array.isArray(finding.assessment.reviewDeletionProposals) || !Array.isArray(finding.assessment.reviewAttachmentChecks) || !finding.assessment.reviewRetrieval) throw new CalendarAnalysisError("Schedule proposals are unavailable. Ask your Manager to check the latest schedule.",404);
  return finding;
}
/** The saved proposals, each with what an earlier removal of its date recorded, so a removal survives reopening. */
export async function savedScheduleDeletionReview(userId:string,id:string,db:DB=createSupabaseAdmin()) {
  const finding = await savedFinding(userId,id,db), proposals = finding.assessment.reviewDeletionProposals!;
  return {proposals:withRemovals(proposals,await scheduleRemovals(userId,proposals.map(item => item.occurrence.id),db))};
}
/** Once every proposed date is confirmed removed, the review is resolved and leaves Today. */
async function resolveWhenRemoved(userId:string, id:string, proposals:ScheduleDeletionProposal[], db:DB) {
  if (!allRemoved(proposals,await scheduleRemovals(userId,proposals.map(item => item.occurrence.id),db))) return false;
  await updateData(db.from("manager_update_findings").update({dismissed_at:new Date().toISOString(),dismissal_reason:"resolved"}).eq("user_id",userId).eq("id",id).is("dismissed_at",null));
  return true;
}
async function findingFor(userId:string, id:string, db:DB) {
  const finding = await savedFinding(userId,id,db);
  if (!await evidencePacketCurrent(userId,finding.assessment.emailEvidence!,true,db)) throw new CalendarAnalysisError("The source evidence changed. Check the schedule again.");
  const retrieval = finding.assessment.reviewRetrieval!;
  if (typeof retrieval.query !== "string" || !Array.isArray(retrieval.seedIds) || typeof retrieval.fingerprint !== "string") throw new CalendarAnalysisError("Schedule evidence is unavailable.");
  const currentPacket = await retrieveEmailEvidence(userId,{query:retrieval.query,seedIds:retrieval.seedIds,automatic:true,calendarReview:retrieval.calendarReview===true?true:undefined},db);
  if (currentPacket.fingerprint !== retrieval.fingerprint || currentPacket.coverage.truncated || currentPacket.coverage.contextComplete === false) throw new CalendarAnalysisError("The source evidence changed. Check the schedule again.");
  for (const source of finding.sources.filter(source => source.type === "email")) {
    const current = await getConnectedUpdateSource(userId,"email",source.id,db);
    if (!current || current.version !== source.version) throw new CalendarAnalysisError("The source evidence changed. Check the schedule again.");
  }
  for (const check of finding.assessment.reviewAttachmentChecks!) {
    if (!check.complete) throw new CalendarAnalysisError("The schedule attachment needs a fresh check.");
    const files = await loadReviewAttachments(userId,check.messageId,db);
    const relevant = scheduleEvidenceAttachments(files,retrieval.calendarReview===true);
    if (relevant.some(file => file.status !== "read" || file.truncated || !file.sha256) || analysisDigest(relevant.map(file => ({id:file.attachmentId,sha256:file.sha256}))) !== analysisDigest(check.attachments)) throw new CalendarAnalysisError("The schedule attachment changed. Check it again.");
  }
  return finding;
}
async function eventFor(userId:string, proposal:ScheduleDeletionProposal) {
  const occurrence = proposal.occurrence, rawId = occurrence.id.startsWith("google:") ? occurrence.id.slice(7) : "";
  if (!/^[a-z0-9][a-z0-9_.@-]{0,1023}$/i.test(rawId) || !occurrence.seriesId) throw new CalendarAnalysisError("This occurrence cannot be reviewed here.",422);
  const token = await getGoogleCalendarAccessToken(userId);
  if (!token) throw new CalendarAnalysisError("Reconnect Google Calendar.",422);
  const response = await fetch(GOOGLE_CALENDAR_EVENTS_URL + "/" + encodeURIComponent(rawId), {headers:{authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new CalendarAnalysisError("The occurrence could not be checked.",response.status === 404 || response.status === 410 ? 404 : 502);
  const event = await response.json();
  const expected = Date.parse(occurrence.startsAt), actual = Date.parse(event.start?.dateTime ?? ""), original = Date.parse(event.originalStartTime?.dateTime ?? "");
  if (event.id !== rawId || event.status === "cancelled" || !event.etag || event.recurringEventId !== occurrence.seriesId || event.recurrence?.length || event.locked || event.eventType && event.eventType !== "default" || !event.organizer?.self || event.attendees?.some((person:{self?:boolean}) => !person.self) || event.extendedProperties?.private?.albarqueCalendarItemId || !Number.isFinite(expected) || actual !== expected || original !== expected || event.summary !== occurrence.title || (event.end?.dateTime ?? "") !== (occurrence.endsAt ?? "") || (event.location ?? "") !== (occurrence.location ?? "")) throw new CalendarAnalysisError("The occurrence changed or needs review in Google Calendar.");
  return { token, rawId, etag:String(event.etag), proposal };
}
export async function scheduleDeletionReview(userId:string,id:string,db:DB=createSupabaseAdmin(), eventIds?: string[]) {
  const finding = await findingFor(userId,id,db);
  const selected = finding.assessment.reviewDeletionProposals!.filter(proposal => !eventIds || eventIds.includes(proposal.occurrence.id));
  const proposals = await Promise.all(selected.map(async proposal => {
    try { const event = await eventFor(userId,proposal); return {...proposal, revision:analysisDigest([id,proposal,event.etag,finding.assessment.emailEvidence,finding.assessment.reviewAttachmentChecks,finding.assessment.reviewRetrieval,finding.sources]), available:true}; }
    catch { return {...proposal, revision:undefined, available:false}; }
  }));
  return {proposals};
}
export async function deleteScheduleOccurrence(userId:string,id:string,input:{eventId?:unknown;revision?:unknown},db:DB=createSupabaseAdmin()) {
  if (typeof input.eventId !== "string" || typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision)) throw new CalendarAnalysisError("Review the occurrence first.",400);
  const finding = await findingFor(userId,id,db);
  const proposal = finding.assessment.reviewDeletionProposals!.find(item => item.occurrence.id === input.eventId);
  if (!proposal || !proposal.evidence?.length) throw new CalendarAnalysisError("Proposal unavailable.",404);
  const event = await eventFor(userId,proposal);
  if (analysisDigest([id,proposal,event.etag,finding.assessment.emailEvidence,finding.assessment.reviewAttachmentChecks,finding.assessment.reviewRetrieval,finding.sources]) !== input.revision) throw new CalendarAnalysisError("The event or evidence changed. Review again.");
  // A claim is permanent even after an unknown response: never repeat a provider write.
  const claimId = scheduleRemovalClaimId(proposal.occurrence.id);
  const claim = await db.from("manager_update_calendar_cache").insert({user_id:userId,id:claimId,active:false,payload:{status:"running"},fetched_at:new Date().toISOString()});
  if (claim.error) {
    if (claim.error.code !== "23505") throw new Error(claim.error.message);
    // Already attempted: report what that attempt recorded, never write again.
    const earlier = (await scheduleRemovals(userId,[proposal.occurrence.id],db)).get(proposal.occurrence.id);
    return earlier === "deleted" ? {status:"deleted",resolved:await resolveWhenRemoved(userId,id,finding.assessment.reviewDeletionProposals!,db).catch(() => false)} : {status:"unverified"};
  }
  try {
    const fresh = await findingFor(userId,id,db), checked = await eventFor(userId,proposal);
    if (analysisDigest([id,proposal,checked.etag,fresh.assessment.emailEvidence,fresh.assessment.reviewAttachmentChecks,fresh.assessment.reviewRetrieval,fresh.sources]) !== input.revision || !fresh.assessment.reviewDeletionProposals!.some(item => analysisDigest(item) === analysisDigest(proposal))) throw new CalendarAnalysisError("The event or evidence changed.");
    const response = await fetch(GOOGLE_CALENDAR_EVENTS_URL + "/" + encodeURIComponent(checked.rawId) + "?sendUpdates=none", {method:"DELETE",headers:{authorization:"Bearer "+checked.token,"if-match":checked.etag},redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error("Provider deletion could not be confirmed.");
    const verify = await fetch(GOOGLE_CALENDAR_EVENTS_URL + "/" + encodeURIComponent(checked.rawId), {headers:{authorization:"Bearer "+checked.token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
    const confirmed = verify.status === 404 || verify.status === 410 || verify.ok && (await verify.json()).status === "cancelled";
    const status = confirmed ? "deleted" : "unverified";
    await updateData(db.from("manager_update_calendar_cache").update({payload:{status}}).eq("user_id",userId).eq("id",claimId));
    // The provider write already happened; failing to mark the review resolved must not report it as unverified.
    const resolved = status === "deleted" && await resolveWhenRemoved(userId,id,fresh.assessment.reviewDeletionProposals!,db).catch(() => false);
    return {status, resolved};
  } catch {
    await updateData(db.from("manager_update_calendar_cache").update({payload:{status:"unverified"}}).eq("user_id",userId).eq("id",claimId));
    return {status:"unverified"};
  }
}
