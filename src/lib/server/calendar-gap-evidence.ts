import { createHash } from "node:crypto";
import { parseTriageAssessment } from "@/lib/email-triage-evidence";
import { ticketCalendarSuggestion, type TicketCalendarSuggestion } from "@/lib/ticket-calendar";
import { zonedDateTimeISO } from "@/lib/proactive-actions";

type MailContent = { text_body?: string | null; html_body?: string | null; attachment_summaries?: unknown };
export type CalendarGapMail = MailContent & {
  id: string;
  subject: string;
  received_at: string;
  triage_decision_evidence?: unknown;
};
/** allDay marks a tentative placeholder: the date is known, the time is not. */
export type CalendarGapSuggestion = TicketCalendarSuggestion & { endsAt?: string; allDay?: true };
const dayMs = 86400000;

export function calendarCommitmentFingerprint(mail: MailContent) {
  return createHash("sha256").update(JSON.stringify([
    mail.text_body ?? null, mail.html_body ?? null, mail.attachment_summaries ?? null,
  ])).digest("hex");
}

export function calendarGapSuggestion(mail: CalendarGapMail, timeZone: string, now = Date.now(), options: { includePast?: boolean } = {}): CalendarGapSuggestion | undefined {
  const stored = mail.triage_decision_evidence as { assessment?: unknown; calendarCommitmentFingerprint?: string } | null;
  const event = stored?.calendarCommitmentFingerprint === calendarCommitmentFingerprint(mail)
    ? parseTriageAssessment(stored.assessment)?.calendarCommitment : undefined;
  if (event?.allDay) {
    let dayStart: number;
    try { dayStart = Date.parse(zonedDateTimeISO(event.startsAt + "T00:00", timeZone)); } catch { return; }
    // The placeholder covers its whole local day, so it stays current until that day has passed.
    if ((!options.includePast && dayStart + dayMs <= now) || dayStart + dayMs <= Date.parse(mail.received_at)) return;
    // An all-day entry is stored, and compared, as its date at 12:00 UTC, whatever the user's time zone.
    return { title: event.title, location: event.location, timeZone, startsAt: event.startsAt + "T12:00:00.000Z", allDay: true };
  }
  if (event) {
    const start = Date.parse(event.startsAt);
    if ((!options.includePast && start <= now) || start < Date.parse(mail.received_at)) return;
    return { title: event.title, location: event.location, timeZone,
      startsAt: new Date(start).toISOString(),
      ...(event.endsAt ? { endsAt: new Date(event.endsAt).toISOString() } : {}) };
  }
  return ticketCalendarSuggestion({
    subject: mail.subject, body: mail.text_body ?? "", html: mail.html_body, receivedAt: mail.received_at,
  }, timeZone, now, options);
}
