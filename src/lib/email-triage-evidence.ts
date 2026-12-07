import { normalizeFullEmailBody } from "./email-body-text";
import { latestEmailText } from "./email-latest-text";
import type { AgentEmailTriageResult, InboundEmailEvent } from "./types";

export type TriageEvidenceSource = {
  id: string;
  kind: "current" | "thread" | "attachment" | "related" | "calendar" | "project";
  title: string;
  text: string;
  direction?: "incoming" | "outgoing";
  receivedAt?: string;
};

export type TriageEvidencePacket = {
  sources: TriageEvidenceSource[];
  coverage: { current: "complete" | "partial" | "unavailable"; conversation: "complete" | "partial"; attachments: "complete" | "partial"; related: "checked" | "unavailable" };
};

type EvidenceQuote = { sourceId: string; quote: string };
type OpenDeadline = { date: string; deadline: EvidenceQuote; continuation: EvidenceQuote };

export type ConfirmedCalendarCommitment = {
  title: string;
  startsAt: string;
  endsAt?: string;
  location: string;
  /**
   * Tentative placeholder: the date is stated but the time is not confirmed. startsAt is then a
   * local YYYY-MM-DD date, and the event is saved as an all-day entry.
   */
  allDay?: true;
  confirmation: EvidenceQuote;
  timing: EvidenceQuote;
};

export type TriageAssessment = {
  relationship: "directed" | "commitment" | "relevant" | "general" | "unknown";
  consequence: "material" | "routine" | "uncertain";
  next: "reply" | "act" | "other" | "none";
  urgency: "high" | "medium" | "low";
  resolution: "open" | "resolved" | "unknown";
  confidence: number;
  independentOfMissingContext?: boolean;
  conditionalAction?: boolean;
  routineEvidenceExcerpt?: number;
  calendarCommitment?: ConfirmedCalendarCommitment;
  evidence: EvidenceQuote[];
  openDeadlines?: OpenDeadline[];
};

export const evidenceTriageMode = () => process.env.ALBARQUE_INBOX_TRIAGE_MODE === "evidence";
const normalized = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
const withoutQuotedHtml = (html?: string) => html?.split(/<blockquote\b|<[^>]+(?:gmail_quote|yahoo_quoted|divRplyFwdMsg)/i)[0];

/** Preserve both ends and selected middle passages. Bound model input even for large MIME parts. */
export function boundTriagePassages(text: string, limit: number) {
  if (text.length <= limit) return text;
  const edge = Math.floor(limit / 4);
  const middle = text.slice(edge, -edge);
  const windows = Array.from({ length: Math.ceil(middle.length / 360) }, (_, index) => {
    const start = index * 360;
    const value = middle.slice(start, start + 480);
    const signals = value.match(/\d|deadline|confirm|changed|cancel|must|required|failed|appointment|締切|変更|必須|確認|截止|必须|确认|取消/gi);
    return { start, value, score: Math.min(signals?.length ?? 0, 12) };
  });
  const selected: typeof windows = [];
  let remaining = limit - 2 * edge - 24;
  for (const window of windows.sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (remaining < 80) break;
    if (selected.some(item => window.start < item.start + item.value.length && item.start < window.start + window.value.length)) continue;
    const value = window.value.slice(0, remaining - 6);
    selected.push({ ...window, value });
    remaining -= value.length + 6;
  }
  return [text.slice(0, edge), ...selected.sort((a, b) => a.start - b.start).map(item => item.value), text.slice(-edge)].join("\n[…]\n");
}

export function currentTriageEvidence(event: Pick<InboundEmailEvent, "subject" | "text" | "html"> & Partial<Pick<InboundEmailEvent, "receivedAt">>) {
  const plain = latestEmailText(normalizeFullEmailBody({ textBody: event.text }));
  const html = latestEmailText(normalizeFullEmailBody({ htmlBody: withoutQuotedHtml(event.html) }));
  const alternatives = [plain, html].filter(Boolean);
  const parts = alternatives.filter((value, index) => index === 0 || !normalized(alternatives[0]).includes(normalized(value)));
  const complete = parts.every(part => part.length <= 6000);
  const text = parts.map(part => boundTriagePassages(part, 6000)).join("\n\n");
  const sources: TriageEvidenceSource[] = [{
    id: "current", kind: "current", title: event.subject.slice(0, 300), text, receivedAt: event.receivedAt,
  }];
  return { sources, coverage: !text ? "unavailable" as const : complete ? "complete" as const : "partial" as const };
}

function isEvidenceQuote(value: unknown): value is EvidenceQuote {
  if (!value || typeof value !== "object") return false;
  const { sourceId, quote } = value as EvidenceQuote;
  return typeof sourceId === "string" && typeof quote === "string" && quote.length <= 400;
}

function calendarDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const day = Date.parse(value);
  return Number.isFinite(day) && new Date(day).toISOString().startsWith(value) ? day : NaN;
}

function isOpenDeadline(value: unknown): value is OpenDeadline {
  if (!value || typeof value !== "object") return false;
  const { date, deadline, continuation } = value as OpenDeadline;
  return typeof date === "string" && Number.isFinite(calendarDay(date)) &&
    isEvidenceQuote(deadline) && isEvidenceQuote(continuation);
}

function isCalendarCommitment(value: unknown): value is ConfirmedCalendarCommitment {
  if (!value || typeof value !== "object") return false;
  const event = value as ConfirmedCalendarCommitment;
  const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (event.allDay !== undefined) {
    // A placeholder is one local date: no clock time and no end.
    return event.allDay === true && typeof event.title === "string" && !!event.title.trim() && event.title.length <= 180 &&
      typeof event.location === "string" && event.location.length <= 300 &&
      typeof event.startsAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(event.startsAt) &&
      new Date(event.startsAt + "T00:00:00Z").toISOString().slice(0, 10) === event.startsAt &&
      event.endsAt === undefined && isEvidenceQuote(event.confirmation) && isEvidenceQuote(event.timing);
  }
  return typeof event.title === "string" && !!event.title.trim() && event.title.length <= 180 &&
    typeof event.location === "string" && event.location.length <= 300 &&
    typeof event.startsAt === "string" && instant.test(event.startsAt) && Number.isFinite(Date.parse(event.startsAt)) &&
    (event.endsAt === undefined || (typeof event.endsAt === "string" && instant.test(event.endsAt) &&
      Date.parse(event.endsAt) > Date.parse(event.startsAt))) &&
    isEvidenceQuote(event.confirmation) && isEvidenceQuote(event.timing);
}

export function parseTriageAssessment(value: unknown): TriageAssessment | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as TriageAssessment;
  if (!["directed", "commitment", "relevant", "general", "unknown"].includes(v.relationship) ||
    !["material", "routine", "uncertain"].includes(v.consequence) ||
    !["reply", "act", "other", "none"].includes(v.next) ||
    !["high", "medium", "low"].includes(v.urgency) ||
    !["open", "resolved", "unknown"].includes(v.resolution) ||
    (v.independentOfMissingContext !== undefined && typeof v.independentOfMissingContext !== "boolean") ||
    (v.conditionalAction !== undefined && typeof v.conditionalAction !== "boolean") ||
    (v.routineEvidenceExcerpt !== undefined && (!Number.isInteger(v.routineEvidenceExcerpt) || v.routineEvidenceExcerpt < 0)) ||
    !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1 ||
    !Array.isArray(v.evidence) || v.evidence.length > 8 ||
    !v.evidence.every(isEvidenceQuote) ||
    (v.openDeadlines !== undefined && (!Array.isArray(v.openDeadlines) ||
      v.openDeadlines.length > 4 || !v.openDeadlines.every(isOpenDeadline)))) return;
  return { ...v, calendarCommitment: isCalendarCommitment(v.calendarCommitment) ? v.calendarCommitment : undefined };
}

/** Number passages from the authored body so routine evidence need not be copied by the model. */
export function triageBodyExcerpts(text: string): string[] {
  const excerpts: string[] = [];
  let remaining = normalized(text);
  while (remaining) {
    const space = remaining.length > 320 ? remaining.lastIndexOf(" ", 320) : -1;
    const end = space >= 160 ? space : 320;
    excerpts.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  return excerpts;
}

export function resolveEvidenceTriage(model: AgentEmailTriageResult, packet: TriageEvidencePacket): AgentEmailTriageResult {
  const a = model.assessment;
  const sources = new Map(packet.sources.map(source => [source.id, source]));
  const matchesQuote = (item: EvidenceQuote, bodyOnly = false) => {
    const source = sources.get(item.sourceId);
    const quote = normalized(item.quote);
    return source && quote.length >= (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(quote) ? 4 : 8) &&
      [source.text, ...(bodyOnly ? [] : [source.title])].some(value => normalized(value).includes(quote));
  };
  const event = a?.calendarCommitment;
  const eventSource = (quote: EvidenceQuote) => ["current", "attachment"].includes(sources.get(quote.sourceId)?.kind ?? "");
  // A tentative all-day placeholder may come from an event the owner is invited to or expected at,
  // so it accepts a directed or relevant relationship at a lower confidence than a confirmed booking.
  const placeholder = event?.allDay === true && a !== undefined &&
    ["commitment", "directed", "relevant"].includes(a.relationship) && a.confidence >= 0.7;
  const calendarCommitment = event && (placeholder || (!event.allDay && a.relationship === "commitment" && a.confidence >= 0.85)) &&
    eventSource(event.confirmation) && eventSource(event.timing) &&
    matchesQuote(event.confirmation) && matchesQuote(event.timing, true) ? event : undefined;
  const evidence = (a?.evidence ?? []).filter(item => matchesQuote(item));
  const currentSource = packet.sources.find(source => source.kind === "current");
  const excerpt = currentSource && a?.routineEvidenceExcerpt !== undefined
    ? triageBodyExcerpts(currentSource.text)[a.routineEvidenceExcerpt]
    : undefined;
  const routineCitation = currentSource && excerpt ? { sourceId: currentSource.id, quote: excerpt } : undefined;
  const receivedDay = calendarDay(currentSource?.receivedAt?.slice(0, 10) ?? "");
  const openDeadlines = (a?.openDeadlines ?? []).filter(({ deadline, continuation }) => {
    const origin = sources.get(deadline.sourceId);
    return (origin?.kind === "thread" || origin?.kind === "current") &&
      sources.get(continuation.sourceId)?.kind === "current" &&
      matchesQuote(deadline, true) && matchesQuote(continuation, true);
  });
  const imminentDeadline = openDeadlines.some(({ date }) => {
    const daysUntilDue = (calendarDay(date) - receivedDay) / 86_400_000;
    return daysUntilDue >= -1 && daysUntilDue <= 1;
  });
  const current = evidence.some(item => sources.get(item.sourceId)?.kind === "current");
  const attachment = evidence.some(item => sources.get(item.sourceId)?.kind === "attachment");
  const thread = evidence.some(item => sources.get(item.sourceId)?.kind === "thread");
  const currentActionDeadline = openDeadlines.length > 0 && a?.resolution === "open" &&
    (a.next === "reply" || a.next === "act") && (a.relationship === "directed" || a.relationship === "commitment");
  const grounded = Boolean(a && ((evidence.length === a.evidence.length && (current || attachment)) || currentActionDeadline));
  const confidently = grounded && a!.confidence >= 0.85;
  const coverageEnough = packet.coverage.current === "complete" && packet.coverage.conversation === "complete" &&
    packet.coverage.attachments === "complete";
  const selfContainedRoutine = a?.independentOfMissingContext === true && a.confidence >= 0.9 &&
    (packet.coverage.current === "complete" || (packet.coverage.current === "partial" && a.relationship === "general"));
  // A verified body passage can ground a routine assessment without a copied quote.
  const groundedRoutineNotice = selfContainedRoutine && a.relationship !== "unknown" && a.relationship !== "commitment" &&
    a.consequence === "routine" && a.next === "none" && a.resolution === "resolved" && a.urgency === "low" &&
    ((routineCitation && matchesQuote(routineCitation, true)) ||
      evidence.some(item => sources.get(item.sourceId)?.kind === "current" && matchesQuote(item, true)));
  if (groundedRoutineNotice && routineCitation && evidence.length < 8 && matchesQuote(routineCitation, true) &&
    !evidence.some(item => item.sourceId === routineCitation.sourceId && item.quote === routineCitation.quote)) {
    evidence.push(routineCitation);
  }
  let queue: AgentEmailTriageResult["queue"] = "review";
  let action: AgentEmailTriageResult["action"] = "none";
  let reason = "Review this email because its significance could not be confirmed.";
  let priority: AgentEmailTriageResult["priority"] = "medium";
  if (a && (confidently || groundedRoutineNotice)) {
    const personal = a.relationship === "directed" || a.relationship === "commitment";
    const requiredAction = !a.conditionalAction && personal && a.resolution === "open" && (a.next === "reply" || a.next === "act");
    if (requiredAction) {
      queue = a.next === "reply" ? "needs_reply" : "to_do";
      action = a.next === "reply" ? "reply" : "do";
    } else if (a.consequence === "material" && a.resolution === "open" && personal && a.next === "other" && current && thread) {
      queue = "waiting";
      action = "wait";
    } else if (a.consequence === "routine" && (a.next === "none" || a.conditionalAction) &&
      (a.resolution !== "open" || a.conditionalAction) && (coverageEnough || (selfContainedRoutine && (current || groundedRoutineNotice))) && a.relationship !== "unknown") {
      queue = "fyi";
    }
    if (requiredAction || a.consequence === "material") {
      priority = a.relationship === "general" || a.relationship === "unknown" ? "medium" : a.urgency;
      if (requiredAction && imminentDeadline) priority = "high";
      reason = model.reason;
    } else if (queue === "fyi") {
      priority = "low";
      reason = model.reason;
    }
  }
  const accepted = groundedRoutineNotice || (confidently && (queue !== "review" || a?.consequence === "material"));
  const relevance = queue === "fyi" ? "generic_bulk" : action === "reply" || action === "do" ? "actionable_work" : "useful_work_context";
  const conversation = queue === "waiting" && model.conversation?.nextActor === "other" ? model.conversation : undefined;
  return { ...model, assessment: a ? { ...a, evidence, calendarCommitment, openDeadlines: openDeadlines.length ? openDeadlines : undefined } : undefined, queue, action, relevance, priority,
    disposition: "inbox", flags: accepted && queue !== "fyi" ? model.flags.filter(flag => flag !== "deadline" && flag !== "marketing") : [],
    dueAt: undefined, conversation, evidence: evidence.map(item => item.quote), reason,
    summary: accepted ? model.summary : "Review this email",
    suggestedAction: accepted ? model.suggestedAction : "Review the original email for context.",
  };
}
