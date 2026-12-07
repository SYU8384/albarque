/** Category names never encode Work preferences. This module is shared by API and UI. */
export const SUGGESTION_MODES = ["balanced", "personal_only", "off"] as const;
export type SuggestionMode = typeof SUGGESTION_MODES[number];
export const SUGGESTION_EMAIL_TYPES = ["personal_correspondence", "invitation", "service_notice", "development_notification", "newsletter", "promotion", "other"] as const;
type SuggestionEmailType = typeof SUGGESTION_EMAIL_TYPES[number];
export type SuggestionDestination = "for_you" | "consider";
const SUGGESTION_ASSESSMENT_VERSION = 1;
export type SuggestionEvidence = { messageId: string; quote: string };
export type SuggestionAssessment = {
  version: number;
  ownership: "user" | "someone_else" | "none" | "uncertain";
  basis: "direct_request" | "user_commitment" | "account_obligation" | "optional_opportunity" | "notice";
  emailType: SuggestionEmailType;
  relevance: string;
  ownershipEvidence: SuggestionEvidence[];
  relevanceEvidence: SuggestionEvidence[];
  confidence: number;
  action: string;
  destination: SuggestionDestination | "none";
  title?: string;
  helpKind?: "decide" | "reply" | "prepare" | "follow_up";
  explanation?: string;
  missingInformation?: string[];
  deadlineEvidence?: SuggestionEvidence[];
  deadlineDate?: string;
  deadlineAt?: string;
  deadlineLabel?: string;
  resolved: boolean;
};
export type SuggestionCategory = { id: string; name: string; description?: string; counterexamples?: string; updatedAt?: string };
export type SuggestionRule = { scope: "category" | "sender" | "email_type"; value: string; mode: SuggestionMode };
export type SuggestionPreferences = { globalMode: SuggestionMode; rules: SuggestionRule[] };
export const DEFAULT_SUGGESTION_PREFERENCES: SuggestionPreferences = { globalMode: "balanced", rules: [] };
export function normalizeSuggestionSender(value: string) {
  const address = value.match(/<([^<>]+)>/)?.[1] ?? value;
  return address.trim().toLowerCase();
}
function evidence(value: unknown): SuggestionEvidence[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((item) => item && typeof item.messageId === "string" && typeof item.quote === "string" && item.quote.trim()
    ? [{ messageId: item.messageId, quote: item.quote.trim().slice(0, 2000) }] : []);
}
export function parseSuggestionAssessment(value: unknown): SuggestionAssessment | undefined {
  if (!value || typeof value !== "object") return;
  const a = value as Record<string, unknown>;
  if (!["user", "someone_else", "none", "uncertain"].includes(String(a.ownership)) ||
      !["direct_request", "user_commitment", "account_obligation", "optional_opportunity", "notice"].includes(String(a.basis)) ||
      !SUGGESTION_EMAIL_TYPES.includes(a.emailType as SuggestionEmailType) ||
      !["for_you", "consider", "none"].includes(String(a.destination)) ||
      typeof a.relevance !== "string" || typeof a.action !== "string" ||
      typeof a.confidence !== "number" || !Number.isFinite(a.confidence) || a.confidence < 0 || a.confidence > 1 ||
      typeof a.resolved !== "boolean") return;
  if (a.deadlineDate != null && (typeof a.deadlineDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(a.deadlineDate) || !Number.isFinite(Date.parse(a.deadlineDate)) || new Date(a.deadlineDate).toISOString().slice(0,10) !== a.deadlineDate)) return;
  if (a.deadlineAt != null && (typeof a.deadlineAt !== "string" || !Number.isFinite(Date.parse(a.deadlineAt)))) return;
  return {
    version: SUGGESTION_ASSESSMENT_VERSION,
    ownership: a.ownership as SuggestionAssessment["ownership"], basis: a.basis as SuggestionAssessment["basis"],
    emailType: a.emailType as SuggestionEmailType, destination: a.destination as SuggestionAssessment["destination"],
    relevance: a.relevance.trim().slice(0, 2000), action: a.action.trim().slice(0, 500),
    ownershipEvidence: evidence(a.ownershipEvidence), relevanceEvidence: evidence(a.relevanceEvidence),
    confidence: a.confidence, resolved: a.resolved,
    deadlineEvidence: evidence(a.deadlineEvidence),
    missingInformation: Array.isArray(a.missingInformation) ? a.missingInformation.filter((item): item is string => typeof item === "string" && !!item.trim()).slice(0, 6).map(item => item.trim().slice(0, 500)) : [],
    ...(["decide", "reply", "prepare", "follow_up"].includes(String(a.helpKind)) ? { helpKind: a.helpKind as SuggestionAssessment["helpKind"] } : {}),
    ...(typeof a.explanation === "string" && a.explanation.trim() ? { explanation: a.explanation.trim().slice(0, 2000) } : {}),
    ...(typeof a.title === "string" ? { title: a.title.trim().slice(0, 500) } : {}),
    ...(typeof a.deadlineDate === "string" ? { deadlineDate: a.deadlineDate } : {}),
    ...(typeof a.deadlineAt === "string" ? { deadlineAt: a.deadlineAt } : {}),
    ...(typeof a.deadlineLabel === "string" ? { deadlineLabel: a.deadlineLabel.slice(0, 100) } : {}),
  };
}
/** Quotes must refer to an actual tenant-owned source supplied to the model. */
export function groundSuggestionAssessment(a: SuggestionAssessment, sources: Array<{ id: string; text: string }>) {
  const valid = (e: SuggestionEvidence) => e.quote.trim().length >= 4 && sources.some(s => s.id === e.messageId && s.text.replace(/\s+/g, " ").includes(e.quote.replace(/\s+/g, " ")));
  const deadlineEvidence = (a.deadlineEvidence ?? []).filter(valid);
  return { ...a, ownershipEvidence: a.ownershipEvidence.filter(valid), relevanceEvidence: a.relevanceEvidence.filter(valid),
    deadlineEvidence, deadlineDate: deadlineEvidence.length ? a.deadlineDate : undefined, deadlineAt: deadlineEvidence.length ? a.deadlineAt : undefined, deadlineLabel: deadlineEvidence.length ? a.deadlineLabel : undefined };

}
export function decideSuggestion(a: SuggestionAssessment | undefined, preferences: SuggestionPreferences, categories: SuggestionCategory[], senders: string[], now = Date.now()): { destination?: SuggestionDestination; reason: string } {
  const deny = preferences.rules.find(r => (r.scope === "sender" && senders.map(normalizeSuggestionSender).includes(r.value)) || (r.scope === "email_type" && r.value === a?.emailType));
  if (deny) return { reason: `Suppressed by ${deny.scope}: ${deny.value}` };
  const modes = categories.length ? categories.map(c => ({ mode: preferences.rules.find(r => r.scope === "category" && r.value === c.id)?.mode ?? preferences.globalMode, name: c.name })) : [{ mode: preferences.globalMode, name: "Default" }];
  const off = modes.find(m => m.mode === "off");
  if (off) return { reason: `Suggestions off: ${off.name}` };
  if (!a || a.version !== SUGGESTION_ASSESSMENT_VERSION) return { reason: "Analysis pending" };
  if (a.resolved || a.destination === "none" || a.confidence < 0.7 || !a.action || !a.relevance || !a.relevanceEvidence.length || a.ownership === "someone_else") return { reason: "No supported next action for you" };
  const personal = a.ownership === "user" && a.ownershipEvidence.length > 0 && ["direct_request", "user_commitment", "account_obligation"].includes(a.basis);
  if (personal) return { destination: "for_you", reason: a.relevance };
  if (modes.some(m => m.mode === "personal_only")) return { reason: "Personal actions only" };
  const expiry = a.deadlineAt ?? (a.deadlineDate ? a.deadlineDate + "T23:59:59.999Z" : undefined);
  if (expiry && Date.parse(expiry) < now) return { reason: "Opportunity expired" };
  return { destination: "consider", reason: a.relevance };
}
export const suggestionLabels = {
  en: { personal_correspondence: "Personal correspondence", invitation: "Application / event invitations", service_notice: "Service / account notices", development_notification: "Development notifications", newsletter: "Newsletters / digests", promotion: "Promotions", other: "Other", direct_request: "Direct request", user_commitment: "Your commitment", account_obligation: "Account obligation", optional_opportunity: "Opportunity", notice: "Notice" },
  zh: { personal_correspondence: "私人往来", invitation: "申请／活动邀请", service_notice: "服务／账户通知", development_notification: "开发通知", newsletter: "通讯／摘要", promotion: "推广", other: "其他", direct_request: "直接请求", user_commitment: "你的承诺", account_obligation: "账户事项", optional_opportunity: "机会", notice: "通知" },
  ja: { personal_correspondence: "個別のやり取り", invitation: "応募・イベント案内", service_notice: "サービス・アカウント通知", development_notification: "開発通知", newsletter: "ニュースレター・まとめ", promotion: "プロモーション", other: "その他", direct_request: "直接の依頼", user_commitment: "自分の約束", account_obligation: "アカウントの対応", optional_opportunity: "機会", notice: "お知らせ" },
};
