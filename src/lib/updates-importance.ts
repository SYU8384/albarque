/** A concrete consequence must be supported by an already-cited passage. */
export const updateImpactCategories = ["deadline", "money", "security", "project", "commitment", "personal_request"] as const;
export type UpdateImportance = {
  category: typeof updateImpactCategories[number];
  consequence: string;
  evidence: string;
  actionBy?: string;
  urgencyEvidence?: string;
  situationKey?: string;
  changeKey?: string;
};
export const importantUpdatesGuidance = `
Updates is a quiet briefing, not another Inbox. Surface a material change to a deadline, money, security, an active project or a confirmed personal commitment. Also surface a new, personally directed substantive request for the recipient's judgment, expertise, work or decision, even without a deadline or existing commitment. An academic colleague asking for a research questionnaire review and a possible referral is such a request. Cite the request itself and use personal_request as its importance category. Keep generic bulk solicitations and routine administrative notices out. Read the latest thread state; do not repeat resolved, superseded or previously published requests. Skip routine account creation/activation, email verification, sign-in codes, access grants with only "if this wasn't you" advice, unchanged parcel tracking, routine receipts, acknowledgments and generic invitations. An actual cancellation, delay requiring a decision, price increase, payment failure, changed project deadline or explicit security incident can qualify. A confirmed future ticket/booking is a commitment; do not repeat its unchanged confirmation. State what changed in summary and explain its concrete impact in significance. Combine related facts into the same finding. Never repeat an unchanged obligation.
Every surface assessment MUST include importance: {"category":"deadline|money|security|project|commitment|personal_request","consequence":"concrete impact on this user","evidence":"exact passage copied from one of the cited source excerpts"}. Uncertain or minor impact means skip. Do not invent relevance. For a consequential action with an explicit future deadline, importance may also include actionBy (ISO timestamp with offset) and urgencyEvidence (an exact cited passage explicitly establishing that deadline). Only deadlines newly within 24 hours can be urgent; otherwise urgency requires an explicit serious security/data-loss incident. Routine deadlines, upcoming events and dramatic wording alone are not urgent. No urgency from conditional recovery boilerplate. Daily briefing delivery is the default. Situation and change keys are assigned by the application, never by the model.
`;
const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
const seriousRisk = /(?:suspicious|unusual|unauthori[sz]ed) (?:activity|access|login|sign.in)|(?:account|data|files?).{0,40}(?:compromised|breached|permanently deleted|permanent deletion)|confirmed (?:breach|compromise)|不正アクセス|情報漏洩|可疑登录|未经授权|数据泄露/i;
export function routineUpdateNotice(text: string) {
  const value = normalize(text);
  const assertions = value.split(/[.!?。！？\n]/).map(part => part.replace(/\b(?:if|unless|in case)\b.*|もし.*|如果.*|如非.*/i, "")).join(" ");
  const material = seriousRisk.test(assertions) || /cancel(?:led|ed|lation)|reschedul|payment failed|price (?:increase|change)|deadline (?:moved|changed)|delivery (?:failed|delayed)|配達.{0,8}(?:遅延|失敗)|中止|取消|涨价|付款失败/i.test(assertions);
  if (material) return false;
  return /(?:account.{0,35}(?:created|activated)|(?:verify|confirm).{0,25}(?:email|address)|(?:activation|verification|sign.in|login) code|(?:was |were )?granted access|access.{0,20}(?:granted|approved)|out for delivery|delivery (?:planned|scheduled)|parcel.{0,40}(?:expected|delivery)|アカウント.{0,15}作成|メールアドレス.{0,15}確認|認証コード|配達予定|账户.{0,12}(?:创建|激活)|验证码|验证.{0,8}邮箱|预计.{0,12}送达)/i.test(value);
}
type Finding = { decision: string; reason: string; summary?: string; significance?: string; urgent?: boolean; importance?: UpdateImportance };
export function curateUpdateImportance<T extends Finding>(finding: T, quotedEvidence: string[], keys: { situationKey: string; changeKey: (evidence: string) => string }, now = new Date()): T {
  if (finding.decision !== "surface") return finding;
  const impact = finding.importance;
  const quotes = quotedEvidence.map(normalize);
  // Compare on letters and digits only, ignoring case, spacing, punctuation and markup, so a quote the
  // model reformatted (curly quotes, a stripped bullet, different casing) is still recognised as the source's own words.
  const loose = (value: string) => normalize(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const looseQuotes = quotedEvidence.map(loose);
  const supported = (quote: unknown): quote is string => typeof quote === "string" && normalize(quote).length >= 8 && loose(quote).length >= 8 &&
    (quotes.some(text => text.includes(normalize(quote))) || looseQuotes.some(text => text.includes(loose(quote))));
  if (!impact || !updateImpactCategories.includes(impact.category) ||
      typeof impact.consequence !== "string" || impact.consequence.trim().length < 8 || impact.consequence.length > 500 ||
      !supported(impact.evidence) || impact.evidence.length > 1000 || !finding.significance?.trim() ||
      routineUpdateNotice(impact.evidence)) {
    return { ...finding, decision: "skip", reason: "no_material_change", urgent: false, importance: undefined };
  }
  const at = impact.actionBy ? Date.parse(impact.actionBy) : NaN;
  const supportedDeadline = Number.isFinite(at) && at > now.getTime() &&
    supported(impact.urgencyEvidence) && /\d/.test(impact.urgencyEvidence) &&
    /deadline|by |before|due|must|期限|締切|まで|截止|之前/i.test(impact.urgencyEvidence);
  const deadline = supportedDeadline && at <= now.getTime() + 86400000;
  const assertions = normalize(impact.evidence).replace(/\b(?:if|unless|in case)\b.*|もし.*|如果.*|如非.*/i, "");
  return { ...finding, ...(supportedDeadline ? { deadlineAt: new Date(at).toISOString(), deadlineQuote: impact.urgencyEvidence } : {}),
    urgent: Boolean(deadline || impact.category === "security" && seriousRisk.test(assertions)),
    importance: { category: impact.category, consequence: impact.consequence.trim(), evidence: normalize(impact.evidence),
      ...(supportedDeadline ? { actionBy: new Date(at).toISOString(), urgencyEvidence: impact.urgencyEvidence } : {}),
      situationKey: keys.situationKey, changeKey: keys.changeKey(normalize(impact.evidence)) } };
}

/** An update whose next step must happen later today, as evidenced by its action-by time. */
export function updateDueToday(importance: Pick<UpdateImportance, "actionBy"> | undefined, now: Date) {
  const actionBy = Date.parse(importance?.actionBy ?? "");
  const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return actionBy > now.getTime() && actionBy < endOfDay;
}
