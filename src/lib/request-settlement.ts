/**
 * When a later email from the same sender shows an earlier request was met:
 * "application received", "payment confirmed", "registration complete". Pure
 * and strict by design. It needs both a completion statement and the same
 * subject matter, and it returns the phrase it relied on so the closed mail can
 * say why. It reads the later email's subject and saved summary, never its body.
 */

export type SettlingMail = { subject: string; summary?: string | null; receivedAt: string };
export type SettledRequest = { subject: string; suggestedAction?: string | null; receivedAt: string; flags?: readonly string[] | null };

export type RequestCompletion = { confirmationId: string; completedAt: string };
export const confirmedRequestReasonPrefix = "Closed automatically: a later email from the same sender";

export function confirmedRequestReason(reason: string, completion: RequestCompletion) {
  // Keep the evidence and closure in the same existing atomic triage update.
  return reason + "\n[confirmation:" + completion.confirmationId + ":" + completion.completedAt + "]";
}

export function readConfirmedRequestReason(reason: string | null | undefined) {
  if (!reason?.startsWith(confirmedRequestReasonPrefix)) return undefined;
  const metadata = reason.match(/\n\[confirmation:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}):([^\]]+)\]$/i);
  if (!metadata || !Number.isFinite(Date.parse(metadata[2]))) return undefined;
  return { reason: reason.slice(0, metadata.index), confirmationId: metadata[1], completedAt: metadata[2] };
}

export const stripeNotificationSender = "notifications@stripe.com";

export function isStripeReceipt(sender: string | null | undefined, subject: string) {
  return sender === stripeNotificationSender && /^thank you for providing additional information\s*$/i.test(subject);
}

/** Stripe acknowledges the submission. */
export function stripeDocumentReceipt(request: SettledRequest, later: SettlingMail) {
  const delay = Date.parse(later.receivedAt) - Date.parse(request.receivedAt);
  if (!(delay > 0 && delay <= 14 * 86_400_000) || request.flags?.includes("security")) return undefined;
  if (!/\b(?:provide|submit|upload)\b[^.!?]{0,100}\bidentity (?:document|verification)\b/i.test(request.suggestedAction ?? "")) return undefined;
  if (!/\bcomplet(?:ed|e) tasks\b/i.test(later.summary ?? "")) return undefined;
  return "Stripe confirmed it received the information";
}

const completion = [
  /\b(?:has|have|had) (?:been )?(?:successfully )?(?:received|processed|completed|approved|accepted|confirmed|submitted|resolved|verified|activated|paid|registered|updated)\b/i,
  /\b(?:was|were|is now|are now) (?:successfully )?(?:received|processed|completed|approved|accepted|confirmed|submitted|resolved|verified|activated|paid|registered)\b/i,
  /\b(?:payment|submission|application|request|registration|verification|enrol?lment|order|form|return|refund) (?:is |was )?(?:received|complete|completed|confirmed|successful|approved|accepted|processed)\b/i,
  /\bsuccessfully (?:submitted|completed|verified|activated|updated|paid|registered)\b/i,
  /\bthank(?:s| you) for (?:submitting|your payment|completing|confirming|verifying|registering)\b/i,
  /受け付けました|受付(?:が)?完了|受理(?:しました|されました)|完了しました|完了いたしました|承認されました|確認が取れました|お支払い(?:が)?完了|登録(?:が)?完了|手続き(?:が)?完了/,
  /已收到|已完成|已受理|已确认|已確認|已通过|提交成功|支付成功|验证成功|注册成功|办理完成|处理完毕/,
];

// Words too common in requests to show that two emails concern the same thing.
const generic = new Set([
  "please", "your", "with", "that", "this", "from", "have", "been", "will", "email", "mail", "click", "link", "verify", "confirm",
  "confirmation", "action", "required", "request", "complete", "completed", "submit", "check", "review", "open", "send", "reply",
  "account", "information", "update", "notice", "message", "about", "regarding", "reminder", "important", "thank", "thanks",
  "application", "registration", "payment", "form", "details", "approval", "approved", "received", "successfully", "status",
]);

const tokens = (text: string) => {
  const normalized = text.normalize("NFKC").toLowerCase().replace(/^(?:(?:re|fwd?|fw)\s*:\s*)+/i, "");
  const words = (normalized.match(/[a-z0-9][a-z0-9-]{3,}/g) ?? []).filter(word => !generic.has(word));
  // A reference number (with a digit) identifies one item; a CJK run or 「quoted」 name does too.
  const references = words.filter(word => word.length >= 6 && /\d/.test(word));
  const cjk = (normalized.match(/[぀-ヿ㐀-鿿]{6,}/gu) ?? []).filter(run => !completion.some(pattern => pattern.test(run)));
  return { words: new Set(words), references: new Set(references), cjk };
};

/** The completion phrase the later email relies on, if it states one. */
export function completionPhrase(mail: SettlingMail) {
  const text = (mail.subject + "\n" + (mail.summary ?? "")).normalize("NFKC");
  for (const pattern of completion) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
}

/** The phrase that settles the request, or undefined when the later email does not clearly do so. */
export function settlingPhrase(request: SettledRequest, later: SettlingMail) {
  if (request.flags?.some(flag => flag === "risk" || flag === "security")) return undefined;
  const received = Date.parse(request.receivedAt), after = Date.parse(later.receivedAt);
  if (!Number.isFinite(received) || !Number.isFinite(after) || after <= received) return undefined;
  const phrase = completionPhrase(later);
  if (!phrase) return undefined;
  const asked = tokens(request.subject + "\n" + (request.suggestedAction ?? ""));
  const answered = tokens(later.subject + "\n" + (later.summary ?? ""));
  const sharedReference = [...asked.references].some(reference => answered.references.has(reference));
  const sharedWords = [...asked.words].filter(word => answered.words.has(word)).length;
  const sharedName = asked.cjk.some(run => later.subject.normalize("NFKC").includes(run) || (later.summary ?? "").normalize("NFKC").includes(run));
  return sharedReference || sharedName || sharedWords >= 2 ? phrase : undefined;
}
