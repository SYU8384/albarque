import { scheduleNotice } from "./updates-calendar-revision";
import type { ReviewOccurrence } from "@/lib/updates-calendar-reconciliation";
import type { NumberedUpdateSource, UpdateFinding } from "@/lib/updates-policy";

export function scheduleEvidenceAttachments<T extends {filename:string}>(files:T[], excludeWorkPlans = false):T[] {
  return files.filter(file => {
    const filename = file.filename.replace(/[_-]+/g," ");
    const unrelated = /\b(?:contact info|e[- ]?mail list)\b/i.test(filename) ||
      (excludeWorkPlans && /\b(?:thesis|dissertation)\s+(?:work|research|writing)\s+(?:schedule|plan)\b/i.test(filename));
    return !unrelated && (files.length === 1 || scheduleNotice.test(file.filename));
  });
}

export type ScheduleDeletionProposal = {
  occurrence: ReviewOccurrence;
  reason: string;
  evidence: Array<{ sourceId: string; title: string; quote: string; location?: string }>;
  /**
   * What an earlier removal of this date recorded, added when proposals are read back. Never part of
   * the stored proposal, so a saved removal survives closing and reopening the review.
   */
  removal?: "deleted" | "unverified";
};

/** Only explicitly cited current instances can become reviewable proposals. */
export function scheduleDeletionProposals(finding: UpdateFinding, sources: NumberedUpdateSource[], current: ReviewOccurrence[]): ScheduleDeletionProposal[] | undefined {
  const input = (finding as UpdateFinding & { deletionProposals?: unknown }).deletionProposals;
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 24) return;
  const seen = new Set<string>();
  const result: ScheduleDeletionProposal[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object" || typeof item.reason !== "string" || !item.reason.trim() || item.reason.length > 500 || /https?:|<\/?[a-z]/i.test(item.reason)) return;
    const event = typeof item.eventId === "string" ? current.find(value => value.id === item.eventId) :
      Number.isInteger(item.eventIndex) ? current[item.eventIndex] : undefined;
    if (event && seen.has(event.id)) return;
    if (!event || !event.id.startsWith("google:") || !event.seriesId || !Array.isArray(item.evidence) || !item.evidence.length || item.evidence.length > 4) return;
    const evidence: ScheduleDeletionProposal["evidence"] = [];
    for (const ref of item.evidence) {
      if (!ref || !Number.isInteger(ref.source) || !Number.isInteger(ref.excerpt) || ref.source < 1 || !finding.evidence?.some(value => value.source === ref.source && value.excerpt === ref.excerpt)) return;
      const source = sources[ref.source], quote = source?.excerpts[ref.excerpt];
      if (source?.type !== "email" || !quote || quote.length < 8 || quote === source.title || /^Attachment:/i.test(quote)) return;
      const marker = source.excerpts.slice(0,ref.excerpt).findLast(value => /^Attachment:|^Email body:$/i.test(value));
      evidence.push({ sourceId: source.id, title: source.title, quote, ...(marker?.startsWith("Attachment:") ? {location:marker} : {}) });
    }
    seen.add(event.id); result.push({ occurrence: event, reason: item.reason.trim(), evidence });
  }
  return result;
}
