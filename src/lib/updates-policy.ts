import type { UpdateFollowUp } from "./updates-follow-up";
import { isTicketConfirmation } from "./ticket-calendar";
import { updatesEmailExclusion } from "./updates-promotions";
import { requiresServiceContext, supportsServiceUsage } from "./updates-relevance";
export const updateSourceTypes = ["email", "calendar", "task", "plan", "note", "memory"] as const;
export type UpdateSourceType = typeof updateSourceTypes[number];
export type UpdatesPreferences = {
  sources: UpdateSourceType[];
  languageMode: "product" | "source" | "designated";
  language: string;
  notifications: "urgent" | "all" | "off";
  quietStart: string; quietEnd: string; urgentBypass: boolean;
};
export const defaultUpdatesPreferences: UpdatesPreferences = {
  sources: [...updateSourceTypes], languageMode: "product", language: "en",
  notifications: "urgent", quietStart: "22:00", quietEnd: "08:00", urgentBypass: false,
};
export function parseUpdatesPreferences(value: unknown): UpdatesPreferences | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !Object.prototype.hasOwnProperty.call(defaultUpdatesPreferences,k))) return;
  const p = { ...defaultUpdatesPreferences, ...v } as UpdatesPreferences;
  if (!Array.isArray(p.sources) || !p.sources.every(s => updateSourceTypes.includes(s)) || new Set(p.sources).size !== p.sources.length) return;
  if (!["product", "source", "designated"].includes(p.languageMode) || typeof p.language !== "string" || p.language.length > 35) return;
  try { new Intl.Locale(p.language); } catch { return; }
  if (!["urgent", "all", "off"].includes(p.notifications) || typeof p.urgentBypass !== "boolean") return;
  if (![p.quietStart, p.quietEnd].every(t => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return;
  return p;
}
export function updatesOutputLanguage(p: UpdatesPreferences, product: string, sourceLanguages: string[] = []) {
  if (p.languageMode === "designated") return p.language;
  // The first source is the trigger. Retrieved context must not change its language.
  if (p.languageMode === "source" && sourceLanguages[0]) return sourceLanguages[0] === "zh" ? "zh-CN" : sourceLanguages[0];
  return product;
}
export function updatesLanguageName(locale: unknown): string {
  if (typeof locale !== "string") return "English";
  try {
    const tag = new Intl.Locale(locale);
    if (tag.language === "ja") return "Japanese";
    if (tag.language === "zh") {
      return tag.script === "Hant" || (!tag.script && ["TW", "HK", "MO"].includes(tag.region ?? "")) ? "Traditional Chinese" : "Simplified Chinese";
    }
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag.baseName) ?? "English";
  } catch {
    return "English";
  }
}

// A numeric date is sufficient. Drop redundant weekday annotations that a
// model may mistranslate. This applies to generated prose, never evidence.
export function normalizeDatedUpdateProse<T extends {
  summary?: string; significance?: string; nextStep?: string;
  confirmedFacts?: Array<{ text: string }>;
}>(finding: T): T {
  const clean = (text: string) => text.replace(
    /(\d{1,2}月\s*\d{1,2}日)\s*[(（](?:[月火水木金土日](?:曜日)?|(?:星期|周|週)[一二三四五六日天])[)）]/gu, "$1",
  );
  return {
    ...finding,
    ...(finding.summary !== undefined ? { summary: clean(finding.summary) } : {}),
    ...(finding.significance !== undefined ? { significance: clean(finding.significance) } : {}),
    ...(finding.nextStep !== undefined ? { nextStep: clean(finding.nextStep) } : {}),
    ...(finding.confirmedFacts ? { confirmedFacts: finding.confirmedFacts.map(fact => ({ ...fact, text: clean(fact.text) })) } : {}),
  };
}

export function matchesUpdateOutputLanguage(summary: string | undefined, locale = "en"): boolean {
  const language = locale.toLowerCase().split("-")[0];
  const kana = summary?.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const han = summary?.match(/\p{Script=Han}/gu)?.length ?? 0;
  const hangul = summary?.match(/\p{Script=Hangul}/gu)?.length ?? 0;
  // A Japanese organization name inside Chinese prose is not Japanese output.
  if (language === "ja") return kana > 0 && kana >= han / 6;
  if (language === "zh") return han > 0 && kana <= Math.max(2, han / 6);
  if (language === "en") {
    const latin = summary?.match(/[A-Za-z]/g)?.length ?? 0;
    const length = summary?.length ?? 0;
    return kana === 0 && hangul === 0 && (han <= Math.max(2, Math.floor(length / 12)) || latin >= han * 3);
  }
  return true;
}

export function matchesUpdateProseLanguage(finding: {summary?:string;significance?:string;nextStep?:string}, locale:string) {
  return [finding.summary, finding.significance, finding.nextStep].every(text =>
    !text?.trim() || matchesUpdateOutputLanguage(text, locale));
}

export function quietUntil(p: UpdatesPreferences, zone: string, urgent: boolean, now = new Date()): Date {
  if (urgent && p.urgentBypass || p.quietStart === p.quietEnd) return now;
  const minute = (d: Date) => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
    return Number(parts.find(x => x.type === "hour")!.value) * 60 + Number(parts.find(x => x.type === "minute")!.value);
  };
  const [sh, sm] = p.quietStart.split(":").map(Number), [eh, em] = p.quietEnd.split(":").map(Number);
  const start = sh * 60 + sm, end = eh * 60 + em;
  const quiet = (m: number) => start < end ? m >= start && m < end : m >= start || m < end;
  if (!quiet(minute(now))) return now;
  // Walk real minutes, rather than adding wall-clock hours, across DST transitions.
  for (let n = 1; n <= 1500; n++) {
    const at = new Date(now.getTime() + n * 60000);
    if (!quiet(minute(at))) return at;
  }
  return new Date(now.getTime() + 86400000);
}
export type UpdateEvidenceSource = {
  type: UpdateSourceType; id: string; version: string; title: string; body: string;
  sender?: string; receivedAt?: string; direction?: string; language?: string;
  attachments?: Array<{ attachmentId: string; filename: string }>;
  supportsFollowUp?: boolean; truncated?: boolean; links: string[]; deadlineAt?: string;
};
export type UpdateFinding = {
  importance?: import("./updates-importance").UpdateImportance;
  decision: "skip" | "surface" | "resolved"; reason: string;
  summary?: string; significance?: string; nextStep?: string; urgent?: boolean; confidence?: number;
  evidence?: Array<{ source: number; excerpt: number }>;
  serviceNotice?: boolean;
  followUp?: UpdateFollowUp;
  nextStepKind?: "other";
  relevanceEvidence?: Array<{source:number;excerpt:number}>;
  relatedLinks?: import("./updates-related-links").UpdateRelatedLink[];
  emailEvidence?: import("./server/email-evidence").EmailEvidencePacket;
  confirmedFacts?: Array<{text:string;evidence:Array<{source:number;excerpt:number}>}>;
};
export type NumberedUpdateSource = UpdateEvidenceSource & { excerpts: string[] };
export function numberUpdateSources(sources: UpdateEvidenceSource[]): NumberedUpdateSource[] {
  return sources.map(s => ({ ...s, excerpts: s.body.split(/\n+/).filter(Boolean).flatMap(line => line.match(/.{1,500}(?:\s|$)|.{1,500}/gu) ?? []).slice(0, 40) }));
}
export function parseUpdateFinding(reply: string, sources: NumberedUpdateSource[], limits = { evidence: 8, confirmedFacts: 6 }): UpdateFinding | undefined {
  let f: UpdateFinding;
  try { f = JSON.parse(reply); } catch { return; }
  if (!f || !["skip", "surface", "resolved"].includes(f.decision) || typeof f.reason !== "string" || !f.reason.trim() || f.reason.length > 500) return;
  const source = sources[0];
  const excluded = source?.type === "email" && updatesEmailExclusion(source.title, source.body, source.sender);
  if (excluded) return { decision: "skip", reason: excluded };
  if (f.decision === "skip") return { decision: "skip", reason: f.reason };
  if (typeof f.confidence !== "number" || !Number.isFinite(f.confidence) || f.confidence < .9 || f.confidence > 1) return;
  if (typeof f.summary !== "string" || !f.summary.trim() || f.summary.length > 1000 ||
      typeof f.significance !== "string" || f.significance.length > 1000 ||
      typeof f.nextStep !== "string" || f.nextStep.length > 500 || typeof f.urgent !== "boolean") return;
  if ([f.summary, f.significance, f.nextStep].some(s => /https?:|!\[|<\/?[a-z]/i.test(s))) return;
  if (!Array.isArray(f.evidence) || !f.evidence.length || f.evidence.length > limits.evidence) return;
  if (!f.evidence.every(e => Number.isInteger(e.source) && Number.isInteger(e.excerpt) && sources[e.source]?.excerpts[e.excerpt]?.length >= 8)) return;
  if (!f.evidence.some(e => e.source === 0)) return;
  if (f.serviceNotice !== undefined && typeof f.serviceNotice !== "boolean") return;
  if (sources[0]?.type === "email" && requiresServiceContext(sources[0], f.serviceNotice === true)) {
    const refs=f.relevanceEvidence;
    if (!Array.isArray(refs) || !refs.length) return {decision:"skip",reason:"service_relevance_unestablished"};
    if (refs.length>4 || !refs.every(e=>Number.isInteger(e.source)&&Number.isInteger(e.excerpt)&&e.source>0&&["task","plan","note","memory"].includes(sources[e.source]?.type)&&typeof sources[e.source]?.excerpts[e.excerpt]==="string")) return;
    if (!refs.some(e=>supportsServiceUsage(sources[e.source].excerpts[e.excerpt]) && supportsServiceUsage(sources[e.source].body))) return {decision:"skip",reason:"service_relevance_unestablished"};
  }
  if(new Set(f.evidence.map(e=>e.source)).size>1 && (!Array.isArray(f.confirmedFacts) || !f.confirmedFacts.length || f.confirmedFacts.length>limits.confirmedFacts || !f.confirmedFacts.every(fact=>typeof fact.text==="string" && fact.text.length<=1000 && Array.isArray(fact.evidence) && fact.evidence.length>0 && fact.evidence.every(e=>f.evidence!.some(ref=>ref.source===e.source&&ref.excerpt===e.excerpt)))))return;
  return f;
}
/** Select exact passages, retaining both the introduction and consequential details near the end. */
export function relevantUpdatePassages(text: string, limit = 5000, query = "") {
  if (text.length <= limit) return text;
  const windows: Array<{ start: number; end: number; score: number }> = [];
  const terms = query.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.slice(0, 12) ?? [];
  for (let start = 0; start < text.length; start += 400) {
    const body = text.slice(start, start + 600);
    const consequence = /\d|deadline|print|ticket|cancel|change|price|total|must|last day|締切|期限|印刷|合計|変更|配送|截止|打印|价格|总计/i.test(body);
    windows.push({ start, end: Math.min(text.length, start + 600), score: (start === 0 ? 8 : 0) + (consequence ? 4 : 0) + terms.filter(t => body.toLowerCase().includes(t)).length });
  }
  const selected: typeof windows = []; let used = 0;
  for (const w of windows.sort((a,b) => b.score-a.score || a.start-b.start)) {
    if (selected.some(s => w.start < s.end && w.end > s.start)) continue;
    if (used + w.end-w.start + 5 > limit) continue;
    selected.push(w); used += w.end-w.start+5;
  }
  return selected.sort((a,b)=>a.start-b.start).map(w=>text.slice(w.start,w.end)).join("\n[…]\n");
}
export function updatesMode() {
  return ["shadow", "on"].includes(process.env.ALBARQUE_CONNECTED_UPDATES ?? "") ? process.env.ALBARQUE_CONNECTED_UPDATES as "shadow" | "on" : "off";
}

/** Priority cues affect queue order only; they never establish truth or permit publication. */
export function updatesCandidatePriority(text:string) {
 return isTicketConfirmation(text) || /deadline|last day|action required|must.{0,25}print|mandatory.{0,25}print|data.loss|suspicious.{0,20}(?:login|access)|締切|最終変更|変更期限|事前.{0,8}印刷|截止|必须.{0,8}打印|最后调整/i.test(text)?75:0;
}
