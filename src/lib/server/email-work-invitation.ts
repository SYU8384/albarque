import { currentTriageEvidence } from "@/lib/email-triage-evidence";
import type { AgentEmailTriageResult, InboundEmailEvent, Workspace } from "@/lib/types";
import { hasEventInvitationSubject } from "./email-attention-intent";
import { hasRecipientObligationOrRequest, isOptionalBroadcastNotice } from "./email-triage-classification";

export function isOptionalEventBroadcast(event: InboundEmailEvent) {
  return hasEventInvitationSubject(event.subject) && isOptionalBroadcastNotice(event) &&
    !hasRecipientObligationOrRequest(event);
}

export function invitationWorkContext(workspace: Workspace | undefined): string[] {
  const answers = workspace?.bootstrapAnswers;
  const profile = answers?.creatorProfile;
  const activeProjects = (workspace?.plans ?? []).filter(plan => plan.status === "active").slice(0, 6);
  return [
    profile?.creatorType,
    profile?.contentOrOffer,
    answers?.personalProfile?.about,
    ...activeProjects.map(plan => plan.title),
  ].flatMap(value => typeof value === "string" && value.trim() ? [value.trim().slice(0, 300)] : []);
}

export function isGroundedWorkInvitation(
  triage: AgentEmailTriageResult,
  event: InboundEmailEvent,
  workContext: readonly string[],
) {
  const match = triage.workInvitation;
  const context = match && workContext[match.contextIndex];
  if (!match || !context || !isOptionalEventBroadcast(event)) return false;
  const date = Date.parse(match.date);
  const receivedDay = Date.parse(event.receivedAt.slice(0, 10));
  if (!Number.isFinite(date) || !Number.isFinite(receivedDay) || date < receivedDay ||
    new Date(date).toISOString().slice(0, 10) !== match.date) return false;

  const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
  const contextQuote = normalize(match.contextQuote);
  if (contextQuote.length < 4 || !normalize(context).includes(contextQuote)) return false;
  const quote = normalize(match.quote);
  if (!/\d|\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|本日|今日|明日|明天|[月火水木金土日]曜|周[一二三四五六日天]|週[一二三四五六日天]/i.test(quote)) return false;
  const [source] = currentTriageEvidence(event).sources;
  return [source.title, source.text].some(text => normalize(text).includes(quote));
}
