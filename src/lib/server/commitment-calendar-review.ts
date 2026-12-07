import {readSharedUpdateActions} from "./shared-update-actions";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { getConnectedUpdateSource, updateData } from "@/lib/server/connected-update-source";
import { calendarGapMailColumns, calendarGapSettings, checkCalendarGaps } from "@/lib/server/calendar-gaps";
import { calendarGapSuggestion, type CalendarGapMail } from "@/lib/server/calendar-gap-evidence";
import { syncApprovedProposalCalendarItems } from "@/lib/server/review-store";
import type { WorkspaceAppliedMutationRef } from "@/lib/types";
import { applyWorkspaceMutationToRows, workspaceObjectSourceRefOperation } from "@/lib/server/workspace-mutation-store";
import { ticketCalendarSuggestion } from "@/lib/ticket-calendar";
import { calendarReviewFallbackMs } from "@/lib/calendar-review-reply";
import { localizedCopy } from "@/lib/preferences";
import { calendarTitle } from "@/lib/updates-calendar-revision";
import type { UpdateEvidenceSource } from "@/lib/updates-policy";

/**
 * Commitment Calendar Item review: inspect an email commitment (finding, proactive event or email) and,
 * given an approval, save it as one idempotent Calendar Item linked to its source email.
 * Returns a plain {status, body} outcome so the HTTP route stays a thin adapter and tests need no requests.
 */
export type CommitmentCalendarReviewOutcome = { status: number; body: Record<string, unknown> };
const reply = (body: Record<string, unknown>, status = 200): CommitmentCalendarReviewOutcome => ({ status, body });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export async function reviewCommitmentCalendar(userId: string, target: { id: string; kind: string | null }, db: SupabaseClient = createSupabaseAdmin(), approval?: { endsAt?: unknown; revision?: unknown; tentative?: unknown; locale?: unknown; reviewedEvent?: unknown; notes?: unknown }) {
  const { id, kind } = target;
  if (!uuid.test(id) || (kind !== "finding" && kind !== "event" && kind !== "email")) {
    return reply({ error: "Invalid update." }, 400);
  }
  let sourceId: string | undefined;
  let version: string | undefined;
  if (kind === "finding") {
    const row = await updateData<{ sources: UpdateEvidenceSource[] }>(db.from("manager_update_findings")
      .select("sources").eq("user_id", userId).eq("id", id).is("dismissed_at", null)
      .not("delivered_message_id", "is", null).maybeSingle());
    const source = row?.sources[0];
    if (source?.type === "email") { sourceId = source.id; version = source.version; }
  } else if (kind === "event") {
    const row = await updateData<{ message_id: string }>(db.from("manager_proactive_events")
      .select("message_id").eq("user_id", userId).eq("id", id).is("dismissed_at", null)
      .not("delivered_message_id", "is", null).maybeSingle());
    sourceId = row?.message_id;
  } else sourceId = id;
  if (!sourceId) return reply({ suggestion: null });

  const [source, settings, mail] = await Promise.all([
    getConnectedUpdateSource(userId, "email", sourceId, db),
    calendarGapSettings(userId, db),
    kind === "email" ? updateData<CalendarGapMail>(db.from("email_messages").select(calendarGapMailColumns)
      .eq("user_id", userId).eq("id", sourceId).eq("direction", "incoming").eq("triage_disposition", "inbox").maybeSingle()) : null,
  ]);
  const document = source?.document;
  if (!source || !document || document.direction === "outgoing" || (version && source.version !== version)) {
    return reply({ suggestion: null });
  }

  if (kind === "email" && !mail) return reply({ suggestion: null });
  const suggestion = mail ? calendarGapSuggestion(mail, settings?.time_zone ?? "UTC", Date.now(), { includePast: true }) : ticketCalendarSuggestion({
    subject: String(document.subject ?? ""),
    body: String(document.text_body ?? ""),
    html: typeof document.html_body === "string" ? document.html_body : undefined,
    receivedAt: String(document.received_at ?? ""),
  }, settings?.time_zone ?? "UTC", Date.now(), { includePast: true });
  if (!suggestion) return reply({ suggestion: null });
  if (approval && approval.revision !== source.version) {
    return reply({ error: "The source email changed. Reopen the update." }, 409);
  }

  let reviewed = suggestion;
  if (approval?.reviewedEvent !== undefined) {
    const event = approval.reviewedEvent as Record<string, unknown> | null;
    if (!event || typeof event.title !== "string" || !event.title.trim() || event.title.length > 300 ||
      typeof event.startsAt !== "string" || !instant.test(event.startsAt) || !Number.isFinite(Date.parse(event.startsAt)) ||
      typeof event.location !== "string" || event.location.length > 500) {
      return reply({ error: "Invalid reviewed event." }, 400);
    }
    reviewed = { ...suggestion, title: event.title.trim(), startsAt: event.startsAt, location: event.location.trim() };
  }
  if (approval?.notes !== undefined && (typeof approval.notes !== "string" || approval.notes.length > 3000)) {
    return reply({ error: "Invalid event notes." }, 400);
  }
  const start = Date.parse(reviewed.startsAt);
  const [availability] = await checkCalendarGaps(userId, [reviewed], db);
  if (availability === "exists") return reply({ suggestion: null, exists: true });
  if (availability === "unavailable") return reply({ error: "Calendar lookup unavailable. Try again." }, 503);
  if (!approval) return reply({ suggestion, revision: source.version });
  const shared=(await readSharedUpdateActions(userId,[sourceId],db)).find(action=>action.kind==="calendar"&&action.state!=="saved"&&(!action.startsAt||Date.parse(action.startsAt)===Date.parse(suggestion.startsAt)));
  if(shared)return reply({error:"Review the linked proposal instead of adding this event separately.",proposalId:shared.proposalId},409);
  // A placeholder is saved as an all-day entry: the date is known, the time is not, so there is no end to enter.
  const allDay = "allDay" in suggestion && suggestion.allDay === true;
  const end = approval.endsAt;
  if (!allDay && (typeof end !== "string" || !instant.test(end) || !Number.isFinite(Date.parse(end)) || Date.parse(end) <= start)) {
    return reply({ error: "Enter an end time after the event starts." }, 400);
  }

  const tentative = !allDay && approval.tentative === true;
  if (tentative && (("endsAt" in suggestion && suggestion.endsAt) || Date.parse(end as string) !== start + calendarReviewFallbackMs)) {
    return reply({ error: "The tentative end no longer matches the suggestion. Reopen the update." }, 409);
  }
  const locale = typeof approval.locale === "string" ? approval.locale : undefined;
  const placeholderNote = allDay ? localizedCopy(locale,
    "Placeholder: the email gave a date but no confirmed time. Update the time once it is settled.",
    "占位日程：邮件只给出了日期，尚未确认时间。确定后请更新时间。",
    "仮の予定：メールには日付のみで、時刻は未確定です。確定したら時刻を更新してください。",
  ) : undefined;
  const tentativeNote = tentative ? localizedCopy(locale,
    "Tentative end time. The email did not specify an end, so one hour was reserved.",
    "结束时间为暂定。邮件未注明结束时间，因此预留了一小时。",
    "終了時刻は仮です。メールに記載がなかったため、開始から1時間を確保しています。",
  ) : undefined;
  const notes = [placeholderNote, tentativeNote, approval.notes].filter(Boolean).join("\n\n");

  const fresh = await getConnectedUpdateSource(userId, "email", sourceId, db);
  if (!fresh || fresh.version !== source.version) {
    return reply({ error: "The source email changed. Reopen the update." }, 409);
  }

  const hash = createHash("sha256").update(JSON.stringify(["ticket-calendar", userId, calendarTitle(suggestion.title), suggestion.startsAt])).digest("hex");
  const calendarId = [hash.slice(0, 8), hash.slice(8, 12), "8" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
  const mutation = applyWorkspaceMutationToRows(userId, {
    id: calendarId, kind: "create_calendar_item",
    calendarItem: {
      title: reviewed.title, startsAt: reviewed.startsAt, location: reviewed.location,
      ...(allDay ? { allDay: true } : { endsAt: end as string }),
      kind: "other", ...(notes ? { notes } : {}),
    },
  }, new Date().toISOString());
  if (mutation.operation !== "insert") throw new Error("Invalid ticket calendar operation.");
  const ref: WorkspaceAppliedMutationRef = {
    kind: "create_calendar_item", operation: "insert", table: "workspace_calendar_items",
    objectType: "calendar_item", objectId: calendarId, mutationId: calendarId,
  };
  const sourceLink = workspaceObjectSourceRefOperation(userId, ref, { emailMessageId: sourceId });
  if (!sourceLink) throw new Error("Missing ticket source link.");
  const { error } = await db.rpc("om_apply_workspace_transaction_v2", {
    p_user_id: userId,
    p_operations: [{ operation: "insert", table: ref.table, row: { ...mutation.row, id: calendarId } }, sourceLink],
  });
  if (error) {
    if (error.message === "This event already exists. Refresh this review.") {
      return reply({ suggestion: null, exists: true });
    }
    if (error.code === "23505") {
      const saved = await updateData(db.from("workspace_calendar_items").select("id")
        .eq("user_id", userId).eq("id", calendarId).maybeSingle());
      if (saved) return reply({ suggestion: null, exists: true });
    }
    throw new Error(error.message);
  }
  const sync = await syncApprovedProposalCalendarItems(userId, [ref]);
  const syncFailed = sync.some(outcome => outcome.status === "failed");
  return reply({ saved: true, syncFailed });
}

