import type { UpdateFollowUp } from "./updates-follow-up";
import { isTicketConfirmation } from "./ticket-calendar";
import { updatesEmailExclusion } from "./updates-promotions";
import { requiresServiceContext, supportsServiceUsage } from "./updates-relevance";
import { splitEmailThreadText } from "./email-thread-segments";
import { latestEmailText } from "./email-latest-text";
import { stripEmailHtml } from "./email-card-preview";

export type ProactiveSource = {
  id: string; sender: string; subject: string; text_body: string; html_body?: string | null;
  received_at: string; processed_at?: string; recipients?: string[]; cc?: string[];
  direction?: string; gmail_labels?: string[] | null; gmail_thread_id?: string | null; in_reply_to?: string | null; message_id?: string; references_header?: string[];
};
export type ProactiveAssessment = {
  importance?: import("./updates-importance").UpdateImportance;
  urgent?: boolean;
  decision: "skip" | "surface"; reason: string;
  summary?: string; significance?: string; nextStep?: string; developmentKey?: string;
  confidence?: number; personallyDirected?: boolean; resolved?: boolean;
  kind?: "attention" | "development" | "opportunity";
  replyAppropriate?: boolean;
  followUp?: UpdateFollowUp;
  nextStepKind?: "other";
  serviceNotice?: boolean;
  topic?: "security";
  relevanceEvidence?: Array<{ contextId: string; quote: string }>;
  evidence?: Array<{ messageId: string; quote: string }>;
  confirmedFacts?: Array<{ text:string; evidence:Array<{messageId:string;quote:string}> }>;
  unresolvedFacts?: string[];
  sourceReferences?: Array<{ messageId: string; label: string }>;
  relatedLinks?: import("./updates-related-links").UpdateRelatedLink[];
  deadlineAt?: string; deadlineQuote?: string;
  eventAt?: string; eventQuote?: string;
};

/** Sparse MIME alternatives need the owned full HTML before selecting evidence. */
export function emailTextNeedsAlternative(text: string) {
  const value = text.trim();
  const withoutLinks = value.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  return (text.length === 200 && !/[.!?。！？]$/.test(value))
    || /^\s*(?:<!doctype|<html|<head|<body)\b/i.test(value)
    || /^(?:メールがうまく表示されない方はこちらをご覧ください|(?:view|read) (?:this |the )?(?:email|message) (?:in (?:your |a )?browser|online)|trouble (?:viewing|reading) (?:this |the )?(?:email|message)\??)[.!?。]?[\s:：]*$/i.test(withoutLinks);
}
export function proactiveText(source: ProactiveSource) {
  const plain = source.text_body || "";
  const html = source.html_body ? stripEmailHtml(source.html_body) : "";
  // Replies and sent mail retain their authored-text boundary. A longer HTML
  // alternative must not revive a quoted request behind a short reply.
  const canUseAlternative = source.direction !== "outgoing" && !/^(?:re|返信|回复|回覆)\s*[:：]/i.test((source.subject ?? "").trim());
  const text = !plain || (canUseAlternative && html.trim() && emailTextNeedsAlternative(plain)) ? html || plain : plain;
  const current = latestEmailText(text);
  // An incoming forward intentionally carries a new source inside its first
  // quoted block. Ordinary replies and sent forwards retain current-text rules.
  if (source.direction === "outgoing" || !/^(?:fw|fwd|転送|转发|轉發|轉寄)\s*[:：]/i.test((source.subject ?? "").trim())) return current;
  const forwarded = splitEmailThreadText(text).find(segment => segment.id !== "current");
  if (!forwarded) return current;
  const body = latestEmailText(forwarded.bodyText.replace(/^\s*>[ ]?/gm, ""));
  if (!body) return current;
  // Keep the original date and attribution: forwarding does not renew a deadline.
  return [current.replace(/^\s*(?:[_-]{3,}|-+\s*Forwarded message\s*-+)\s*$/gim, "").trim(), forwarded.headerText, body].filter(Boolean).join("\n\n");
}

/** Ignore soft wrapping between Japanese characters; preserve every non-whitespace character and Latin word boundary. */
export function normalizeProactiveEvidence(text: string) {
  return text.replace(/\s+/g, " ").replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。！？：；）】〉」』]) +(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, "$1").trim();
}

/** Match confirmation facts, not sender identities or a model's summary.
 * Conditional recovery boilerplate is not evidence of actual compromise. */
function routineAccountConfirmation(source: ProactiveSource): boolean {
  if (source.direction === "outgoing") return false;
  const text = source.subject + "\n" + proactiveText(source);
  const confirmation = /\b(?:account(?: \([^\n)]{0,80}\))? (?:was |has been )?renamed|(?:password|account name|security info(?:rmation)?|alias) (?:was |has been |has )?(?:changed|updated|added)|(?:passkey|security key|sign.in method) (?:was |has been )?(?:recently )?(?:added|created))\b|(?:renamed|changed|updated).{0,50}\b(?:your|microsoft) account\b|(?:アカウント名|パスワード).{0,12}(?:変更され|変更しました)|パスキー.{0,12}追加|(?:账户|帐户|账号).{0,12}(?:已重命名|名称已更改)|密码已(?:更改|修改)|(?:已添加|添加了).{0,12}(?:通行密钥|安全密钥)/i.test(text);
  if (!confirmation) return false;
  const notice = /\b(?:account|password|passkey|security)\b|アカウント|パスワード|パスキー|账户|帐户|账号|密码|通行密钥/i.test(source.subject);
  const conditionalAdvice = /\b(?:if this wasn.t you|if you (?:didn.t|did not)|if you (?:don.t|do not) recogni[sz]e)\b|心当たり|如果这不是你|如非本人/i.test(text);
  if (!notice && !conditionalAdvice) return false;
  // Evaluate assertions separately from hypothetical "if this wasn't you" advice.
  const assertions = text.split(/[\n.!?;。！？；]+/).map(sentence =>
    sentence.replace(/\b(?:if|unless|in case)\b.*|もし.*|如果.*|若.*|如非.*/i, "")
  ).join("\n");
  const serious = /\b(?:suspicious|unusual|unauthori[sz]ed) (?:sign.in|activity|access|login)|\b(?:account|access|data|files?).{0,60}\b(?:compromised|locked|blocked|suspended|deleted|deletion|lost|erased)|\b(?:locked|blocked|suspended).{0,30}\b(?:account|access)|不審な|不正な|ロックされ|削除され|可疑.{0,8}(?:活动|登录)|未经授权|(?:账户|帐户|账号).{0,12}(?:锁定|封禁)|(?:数据|文件).{0,12}(?:删除|丢失)/i.test(assertions);
  // A confirmation attached to a separate direct request still needs assessment.
  const requests = assertions.replace(/\bplease (?:review|check) (?:your )?recent (?:account )?activity(?: to confirm (?:this|it) was you)?/ig, "");
  const independentRequest = /\b(?:please|you must|you need to|action required)\b|お願いします|してください|请(?:回复|提交|签署|完成)|必须/i.test(requests);
  return !serious && !independentRequest;
}

/** Cheap candidate gate. Passing this gate never means publication. */
export function proactiveExclusion(source: ProactiveSource): string | undefined {
  if (source.gmail_labels?.some(label => ["DRAFT", "SPAM", "TRASH"].includes(label))) return "mailbox_ineligible";
  if (source.direction === "outgoing") return "outgoing";
  if (routineAccountConfirmation(source)) return "routine_account_confirmation";
  const text = `${source.subject}\n${proactiveText(source)}`;
  const excluded = updatesEmailExclusion(source.subject, proactiveText(source), source.sender);
  if (excluded) return excluded;
  // A notice can explain authentication without delivering a disposable code.
  // Require a nearby credential value (or a code-specific subject plus value).
  const codeLabel = /\b(?:one.time password|verification code|authentication code|otp|sign.in code)\b|認証コード|検証コード|验证码|驗證碼/i;
  const deliveredValue = /^\s*(?:(?:is|为|為|是|は)\s*)?[:：]?\s*(?=[A-Z0-9]*\d)[A-Z0-9]{4,10}(?=$|[^\p{L}\p{N}])/u;
  const deliveredCode = [...text.matchAll(new RegExp(codeLabel, "gi"))].some(label =>
    deliveredValue.test(text.slice(label.index + label[0].length))
  );
  if (deliveredCode || (codeLabel.test(source.subject) && deliveredValue.test(proactiveText(source)))) return "authentication_code";
  // A confirmed event can remain useful after the payment/RSVP step is done.
  if (isTicketConfirmation(source.subject)) return undefined;
  if (/\byour (?:booking|reservation|appointment|tickets?).{0,35}\bconfirmed\b|\bconfirmed (?:booking|reservation|appointment|tickets?)\b|予約(?:が|は)?確定|予約を承りました|出欠[：:]\s*出席/i.test(text)) return undefined;
  // Commercial messages can still carry a consequential personal requirement.
  if (/\b(?:last day|adjustment deadline|manage (?:your |the )?delivery|subscription.{0,30}(?:price|change)|price.{0,20}(?:increase|change)|must.{0,25}print|print.{0,25}(?:ticket|advance)|ticket.{0,25}(?:collect|ready|download))\b|最終変更|変更期限|定期.{0,15}(?:配送|価格)|事前.{0,8}印刷|印刷.{0,8}必要|领取.{0,8}票|打印.{0,8}票|调整截止/i.test(text)) return undefined;
  if (/\b(?:order tracking|out for delivery|your order|shipment|payment receipt|purchase receipt|your receipt)\b|配達中|発送済み|配送状況/i.test(text)) return "commercial_or_broadcast";
  if (/\b(?:shipment-tracking|auto-confirm|order-update)@amazon\./i.test(source.sender)) return "commercial_notification";
  if (/^thanks[,.!]?\s*(?:(?:sounds good|got it|noted)[.!]?\s*)?(?:see you there[.!]?)?$/i.test(proactiveText(source).trim())) return "routine_acknowledgment";
  return undefined;
}

/** Only quotes in the bounded, owned source packet can justify publication. */
export function parseProactiveAssessment(reply: string, sources: ProactiveSource[], now = new Date(), context: Array<{ id: string; body: string }> = [], minimumConfidence = 0.9): ProactiveAssessment | undefined {
  let a: ProactiveAssessment;
  try { a = JSON.parse(reply); } catch { return undefined; }
  if (!a || !["skip", "surface"].includes(a.decision) || typeof a.reason !== "string") return undefined;
  if (a.decision === "skip") {
    if (["resolved","handled","completed"].includes(a.reason) && a.evidence !== undefined) {
      if (typeof a.developmentKey!=="string" || !a.developmentKey.trim() || a.developmentKey.length>1000 || !Array.isArray(a.evidence) || !a.evidence.length || a.evidence.length>4 || !a.evidence.every(e=>e && typeof e.quote==="string" && normalizeProactiveEvidence(e.quote).length>=8 && sources.some(s=>s.id===e.messageId && normalizeProactiveEvidence(`${s.subject}\n${proactiveText(s)}`).includes(normalizeProactiveEvidence(e.quote))))) return undefined;
      return {decision:"skip",reason:a.reason,developmentKey:a.developmentKey,evidence:a.evidence};
    }
    return { decision:"skip",reason:a.reason.slice(0,300) };
  }
  const source = sources[0];
  const excluded = source && updatesEmailExclusion(source.subject, proactiveText(source), source.sender);
  if (excluded) return { decision: "skip", reason: excluded };
  if (sources[0] && routineAccountConfirmation(sources[0])) return { decision: "skip", reason: "routine_account_confirmation" };
  if (typeof a.confidence !== "number" || !Number.isFinite(a.confidence) || a.confidence < minimumConfidence || a.confidence > 1 || a.resolved !== false) return undefined;
  if (a.topic !== undefined && a.topic !== "security") return undefined;
  if (a.kind !== undefined && !["attention", "development", "opportunity"].includes(a.kind)) return undefined;
  const contextualDevelopment = a.kind === "development" && a.personallyDirected === false;
  if (a.kind !== "opportunity" && !contextualDevelopment && a.personallyDirected !== true) return undefined;
  if ((a.kind === "opportunity" || contextualDevelopment) && (!Array.isArray(a.relevanceEvidence) || !a.relevanceEvidence.length)) return undefined;
  if (a.relevanceEvidence !== undefined) {
    if (!Array.isArray(a.relevanceEvidence) || a.relevanceEvidence.length > 4 || !a.relevanceEvidence.every(e => e && typeof e.quote === "string" && e.quote.trim().length >= 8 && context.some(c => c.id === e.contextId && c.body.includes(e.quote)))) return undefined;
  }
  if (a.serviceNotice !== undefined && typeof a.serviceNotice !== "boolean") return undefined;
  const trigger = sources[0];
  if (trigger && requiresServiceContext({sender:trigger.sender,title:trigger.subject,body:proactiveText(trigger)}, a.serviceNotice === true)
    && !a.relevanceEvidence?.some(e => supportsServiceUsage(e.quote) && supportsServiceUsage(context.find(c=>c.id===e.contextId)?.body ?? ""))) {
    return {decision:"skip",reason:"service_relevance_unestablished"};
  }
  if (a.kind !== undefined && typeof a.replyAppropriate !== "boolean") return undefined;
  if ((a.summary?.length ?? 0) > 800 || (a.nextStep?.length ?? 0) > 400) return undefined;
  if ([a.summary, a.significance, a.developmentKey].some(v => typeof v !== "string" || !v.trim() || v.length > 1000)) return undefined;
  if (typeof a.nextStep !== "string") return undefined;
  if (!Array.isArray(a.evidence) || !a.evidence.length || a.evidence.length > 4) return undefined;
  for (const e of a.evidence) {
    if (!e || typeof e.messageId !== "string") return undefined;
    const source = sources.find(s => s.id === e.messageId);
    if (!source || typeof e.quote !== "string" || normalizeProactiveEvidence(e.quote).length < 8 || !normalizeProactiveEvidence(`${source.subject}\n${proactiveText(source)}`).includes(normalizeProactiveEvidence(e.quote))) return undefined;
  }
  if (!a.evidence.some(e => e.messageId === sources[0]?.id)) return undefined;
  if (a.sourceReferences !== undefined) {
    if (!Array.isArray(a.sourceReferences) || a.sourceReferences.length > 4 || !a.sourceReferences.every(ref =>
      ref && typeof ref.messageId === "string" && typeof ref.label === "string" && ref.label.trim().length > 0 && ref.label.length <= 100 &&
      !/[\r\n]/.test(ref.label) && !/(?:https?:|www\.)/i.test(ref.label) &&
      sources.some(s => s.id === ref.messageId) && a.evidence!.some(e => e.messageId === ref.messageId)
    )) return undefined;
    a.sourceReferences = a.sourceReferences.filter((ref, index, all) => all.findIndex(other => other.messageId === ref.messageId) === index).map(ref => ({ messageId: ref.messageId, label: ref.label.trim() }));
  }
  if (a.confirmedFacts !== undefined) {
    if (!Array.isArray(a.confirmedFacts) || a.confirmedFacts.length>8 || !a.confirmedFacts.every(f=>f && typeof f.text==="string" && f.text.length>0 && f.text.length<=500 && Array.isArray(f.evidence) && f.evidence.length>0 && f.evidence.length<=4 && f.evidence.every(e=>typeof e.quote==="string" && normalizeProactiveEvidence(e.quote).length>=8 && sources.some(s=>s.id===e.messageId && normalizeProactiveEvidence(`${s.subject}\n${proactiveText(s)}`).includes(normalizeProactiveEvidence(e.quote)))))) return undefined;
  }
  if(a.unresolvedFacts!==undefined && (!Array.isArray(a.unresolvedFacts)||a.unresolvedFacts.length>6||!a.unresolvedFacts.every(f=>typeof f==="string"&&f.length>0&&f.length<=500))) return undefined;
  if(!a.sourceReferences?.length) a.sourceReferences=[...new Set(a.evidence.map(e=>e.messageId))].map(messageId=>({messageId,label:sources.find(s=>s.id===messageId)!.subject.slice(0,100)||"Email"}));
  if (a.deadlineAt !== undefined) {
    if (typeof a.deadlineAt !== "string" || !Number.isFinite(Date.parse(a.deadlineAt)) || Date.parse(a.deadlineAt) <= now.getTime()) return undefined;
    if (typeof a.deadlineQuote !== "string" || a.deadlineQuote.length < 8 || !sources.some(s => proactiveText(s).includes(a.deadlineQuote!))) return undefined;
  }
  if (a.eventAt !== undefined && (typeof a.eventAt !== "string" || !Number.isFinite(Date.parse(a.eventAt)) || Date.parse(a.eventAt) <= now.getTime() || typeof a.eventQuote !== "string" || a.eventQuote.length < 8 || !sources.some(s => `${s.subject}\n${proactiveText(s)}`.includes(a.eventQuote!)))) return undefined;
  return a;
}

export function proactiveBody(a: ProactiveAssessment) {
  return [a.summary, a.nextStep].filter(Boolean).join("\n\n");
}

export function selectProactiveContext(entries: Array<{ id: string; status: string; section: string; topicTitle?: string; bodyMd: string }>, sources: ProactiveSource[]) {
  const tokens = new Set(sources.flatMap(s => `${s.sender} ${s.subject} ${proactiveText(s)}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []));
  return entries.filter(e => e.status === "active").map(e => {
    const body = `${e.topicTitle ?? ""} ${e.bodyMd}`.toLowerCase();
    const score = [...tokens].reduce((n, t) => n + (body.includes(t) ? 1 : 0), 0) + (e.section === "user_profile" ? 3 : 0);
    return { e, score };
  }).filter(v => v.score > 0).sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id)).slice(0, 12).map(({ e }) => ({ id: e.id, title: e.topicTitle, body: e.bodyMd.slice(0, 1800) }));
}
