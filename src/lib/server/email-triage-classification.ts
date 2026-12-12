import { hasBulkAnnouncementAudience, hasCommittedRecipientObligation, hasDirectRecipientRequest, isBotReviewStatusUpdate, isRecipientCollaborationInvitation, isOptionalOpportunityAnnouncement } from "./email-attention-intent";
import { isRoutineScheduledBillingText, stripBillingDisclaimers } from "@/lib/billing-notice";
import { latestEmailText } from "@/lib/email-latest-text";
import { readConfirmedRequestReason } from "@/lib/request-settlement";
import { emailSenderKind, pressingNotice } from "@/lib/email-sender-kind";
import { confirmedFlightEmailText } from "./email-flight-proposals";
import {
  normalizeStoredDisposition,
  normalizeTriageFlags,
  normalizeTriageQueue,
} from "@/lib/triage-decision";
import {
  normalizeLegacyTriageLabel,
  normalizeTriagePriority,
  normalizeTriageSource,
} from "./email-triage-normalization";
import type {
  AgentEmailTriageResult,
  EmailLabelSummary,
  EmailTriageDisposition,
  EmailTriageFlag,
  EmailTriageLabel,
  EmailTriagePriority,
  EmailTriageQueue,
  EmailTriageSource,
  EmailTriageV2,
  InboundEmailEvent,
  MailStatus,
} from "@/lib/types";
import type {
  EmailRelevanceInput,
  EmailBroadcastClassification,
  EmailWorkRelevance,
  EmailTriageClassification,
  EmailLlmTriageSkipDecision,
  EmailMessageTriageRow,
} from "./email-triage-types";

import { normalizeLockedFields, asRecord } from "./email-triage-message";

const genericAutomatedPattern =
  /\b(newsletter|unsubscribe|digest|roundup|promotion|promotional|promo|coupon|sale|discount|clearance|points|limited offer|new arrivals?|rankings?|long reads?|podcasts?|mailmagazine|marketing|automated|receipt|weekly reads?|daily reads?|this week'?s long reads|edition|briefing|full access|for less|digital plus|subscriber links?|membership offer|special offer|subscription offer|price offer|half[- ]price|save \d+%|\d+% off|[0-9]+ percent off)\b|(?:\u30bb\u30fc\u30eb|\u5272\u5f15|\u30af\u30fc\u30dd\u30f3|\u30dd\u30a4\u30f3\u30c8|\u30e9\u30f3\u30ad\u30f3\u30b0|\u5165\u8377|\u8ca9\u58f2\u4e2d|\u9084\u5143|\u30e1\u30eb\u30de\u30ac|\u30ad\u30e3\u30f3\u30da\u30fc\u30f3)/;

const noReplySenderPattern =
  /\b(no[-_]?reply|noreply|notification|newsletter|mailmagazine)@/;

const clearSpamPattern =
  /\b(lottery|sweepstakes|winner|free money|crypto giveaway|forex signal|casino bonus|miracle cure|act now to claim|viagra)\b/;

const accountIssuePattern =
  /\b(security alert|unusual sign[- ]?in|suspicious login|password reset|2fa|two-factor|verification code|account locked|account unlocked|has been unlocked|account suspended|copyright strike|policy violation|dmca|monetization|payout (?:failed|problem|suspended|blocked)|creator fund|platform account)\b|\b(?:payouts? (?:to your (?:bank|account) )?(?:(?:are|is|have been|has been) )?(?:paused|on hold|disabled|suspended)|paused payouts|(?:charges|payments) will be paused|(?:provide|upload|submit) (?:an? )?(?:identity|id) document|verify your identity|identity verification (?:is )?required)\b/;

const broadcastFooterPattern =
  /\b(unsubscribe|opt[- ]?out|manage (?:your )?preferences|email preferences|preference center|view (?:this )?(?:email|message) in (?:your )?browser|view in browser|browser version|mailing list)\b|(?:配信(?:停止|解除)|購読(?:解除|停止)|退订|退訂|取消订阅|取消訂閱)/;

const broadcastSenderPattern =
  /\b(no[-_]?reply|noreply|newsletter|mailmagazine|marketing|promotions?|promo|offers?|deals?|news|updates?|info)@/;

const broadcastEditorialPattern =
  /\b(newsletter|digest|roundup|edition|briefing|weekly reads?|daily reads?|long reads?|podcasts?|subscriber links?|mailmagazine)\b/;

const broadcastPromoPattern =
  /\b(promotion|promotional|promo|coupon|sale|discount|clearance|limited offer|special offer|membership offer|subscription offer|price offer|half[- ]price|full access|for less|digital plus|save \d+%|\d+% off|[0-9]+ percent off|campaign)\b|(?:\u30bb\u30fc\u30eb|\u5272\u5f15|\u30af\u30fc\u30dd\u30f3|\u30dd\u30a4\u30f3\u30c8|\u30e9\u30f3\u30ad\u30f3\u30b0|\u5165\u8377|\u8ca9\u58f2\u4e2d|\u9084\u5143|\u30e1\u30eb\u30de\u30ac|\u30ad\u30e3\u30f3\u30da\u30fc\u30f3)/;

// Discounts are often written without spaces or with full-width characters.
const compactPromotionPattern =
  /\d+(?:[.,]\d+)?\s*%\s*(?:off\b|オフ|割引)|\d(?:\.\d+)?折|半額|促销|促銷|优惠|優惠|折扣/;

function hasPromotionalContent(text: string) {
  return broadcastPromoPattern.test(text) ||
    compactPromotionPattern.test(text.normalize("NFKC")) ||
    /\bfree (?:shipping|delivery) (?:with|on|for) (?:all )?(?:[\w-]+ ){0,4}orders? (?:over|above|of)\b/.test(text);
}

// Require an actual recipient obligation, not a generic mention of approval,
// an unapproved-medicine disclaimer, or instructions to enter a coupon code.
const recipientWorkflowRequestPattern =
  /(?:承認|提出|申請)(?:の(?:お願い|依頼|期限|締切)|(?:を|が)(?:お願い|必要)|して(?:ください|下さい|いただ)|(?:を)?(?:進めて|完了して|済ませて)(?:ください|下さい)|期限|締切)|ご(?:承認|提出|申請)(?:を)?(?:ください|下さい|お願い)/;

const recipientTransactionalSubjectPattern =
  /\b(?:your (?:appointment|booking|reservation|order) (?:is |has been )?(?:confirmed|scheduled|received|cancelled|canceled|rescheduled)|(?:appointment|booking|reservation|order) (?:confirmation|confirmed)|payment (?:failed|problem|declined)|your (?:receipt|invoice))\b|(?:【予約(?:確定|完了|変更|取消)】|予約(?:確定|完了)(?:の)?お知らせ|(?:ご)?予約(?:が|を)?(?:確定しました|完了しました|承りました|ありがとうございます|変更しました|キャンセルしました)|(?:ご)?予約内容の(?:ご?確認|お知らせ)(?:$|[！!。 :：])|お支払い(?:が|に)?(?:失敗しました|問題)|決済(?:が|に)?(?:失敗しました|エラー)|ご注文(?:番号|の確認)|预约(?:已)?(?:确认|成功)|預約(?:已)?(?:確認|成功)|(?:支付|付款)(?:失败|失敗|成功|确认|確認)|订单(?:已)?确认|訂單(?:已)?確認)/;

const recipientTransactionReferencePattern =
  /(?:予約(?:番号|id)|(?:appointment|booking|reservation) (?:number|id)|confirmation (?:number|id))\s*[:：#]?\s*[a-z0-9][a-z0-9-]{2,}\b|(?:予約日時|診療日時)\s*(?:は|[:：])\s*\d{1,4}(?:年|月|[-/])/;

function isRecipientScopedTransactionalNotice(event: EmailRelevanceInput, text = meaningfulEmailText(event)) {
  return recipientTransactionalSubjectPattern.test(event.subject.normalize("NFKC").toLowerCase()) ||
    recipientTransactionReferencePattern.test(text.normalize("NFKC"));
}

const broadcastDigestDeliveryPattern =
  /\b(?:icymi|delivered to your inbox|latest (?:ai|tech|industry)? ?trends?)\b/;

const broadcastPersonalActionExceptionPattern =
  /\b(security alert|unusual sign[- ]?in|suspicious login|password reset|verification code|account locked|account suspended|payout (?:failed|problem|suspended|blocked)|payment failed|payment problem|payroll|timesheets?|time sheets?|working-hours|working hours input|work hours input|school form|university form|employment|approval required|booking request|sponsorship request|collaboration request|partnership proposal|brand deal request|paid collaboration proposal|sponsored (?:video )?campaign|rate card|client request|customer request|student question|support request|refund request|contract ready|proposal received|invoice for|payment for|pull request|commented on this pull request|review requested)\b|(?:\u52e4\u52d9\u5165\u529b|\u52e4\u52d9|\u6388\u696dta|\u9ad8\u5ea6\u6388\u696dta|\u30ab\u30ea\u30ad\u30e5\u30e9\u30e0ta|\u81e8\u6642\u96c7\u7528|\u7d66\u4e0e|\u8cc3\u91d1|\u5831\u916c|\u4e8b\u52d9\u6240|\u653f\u6cbb\u7d4c\u6e08\u5b66\u90e8)/;

const platformOperationalSenderPattern =
  /\b(notifications@github\.com|notifications@vercel\.com|hello@notify\.railway\.app|notify@railway\.app)\b/;

const platformOperationalIssuePattern =
  /\b(run failed|workflow failed|workflow run failed|check failed|build failed|deployment failed|failed deployment|failed deploy|failed preview deployment|failed cli deployment|deploy hook deployment|ci failed|e2e checks?|pipeline failed|job failed|incident|outage)\b/;

const strongWorkSignalPattern =
  /\b(sponsor|sponsorship|brand deal|brand partnership|partner(?:ship)?|collab(?:oration)?|campaign|booking|booked|course|workshop|product order|wholesale|licens(?:e|ing)|usage rights?|press trip|media kit|rate card|proposal|quote|contract|budget|grant|invitation|speaking|interview|commission|deliverable|invoice for|payment for|refund request|support request|employment|employer|work(?:ing)? hours?|working-hours|timesheets?|time sheets?|payroll|wages?|salary|payout|shift|teaching assistant|research assistant|\bta\b|university|school|faculty|department|semester|admin office|administrative office|work management system|approval|forms?)\b|(?:\u52e4\u52d9\u5165\u529b|\u52e4\u52d9|\u6388\u696dta|\u9ad8\u5ea6\u6388\u696dta|\u30ab\u30ea\u30ad\u30e5\u30e9\u30e0ta|\u81e8\u6642\u96c7\u7528|\u7d66\u4e0e|\u8cc3\u91d1|\u5831\u916c|\u627f\u8a8d|\u7533\u8acb|\u63d0\u51fa|\u5165\u529b|\u4e8b\u52d9\u6240|\u653f\u6cbb\u7d4c\u6e08\u5b66\u90e8)/;

const audienceBusinessSignalPattern =
  /\b(client|customer|student|subscriber)\b/;

const audienceWorkContextPattern =
  /\b(question|request|reply|respond|asked|complaint|refund|support request|booking|order|course|lesson|workshop|call|meeting|schedule|available|availability)\b/;

const automatedWorkExceptionPattern =
  /\b(new booking|booking request|sponsorship request|collaboration request|partnership proposal|brand deal request|client request|customer request|student question|support request|refund request|invoice for|payment for|proposal received|contract ready|approval required|timesheet reminder|working hours input|work hours input)\b/;

const workRequestPattern =
  /\b(can you|could you|would you|please|reply|respond|send|share|confirm|schedule|available|availability|call|meeting|review|sign|submit|upload|complete|fill out|fill in|enter|input)\b|(?:\u304a\u9858\u3044|\u78ba\u8a8d|\u63d0\u51fa|\u5165\u529b|\u627f\u8a8d)/;

const casualHumanRequestPattern =
  /\b(?:pls|plz|please)\s+(?:send|share|reply|respond|confirm|check|review|clarify)\b|\b(?:send|share)\s+(?:me|us)\b|\b(?:can|could|would)\s+you\s+(?:send|share|reply|respond|confirm|check|review|clarify)\b/;

const directHumanReplyRequestPattern =
  /\b(reply|respond|question|request|can you|could you|would you|please|pls|plz|clarify|let me know|what (?:you'd|you would) like|asking what)\b/;

const workTaskActionPattern =
  /\b(to do|action required|please complete|please review|review this|upload|sign|submit|verify|complete|fill out|fill in|enter|input|working hours input|work hours input|timesheet)\b|(?:\u52e4\u52d9\u5165\u529b|\u63d0\u51fa|\u5165\u529b|\u627f\u8a8d|\u7533\u8acb)/;

const schedulingPattern =
  /\b(schedule|calendar|available|availability|call|meeting|book a time|time slot)\b/;

const commercialPattern =
  /\b(rate card|proposal|quote|contract|budget|usage rights?|licens(?:e|ing)|invoice for|payment for|payout|wages?|salary|payroll|sponsor|partnership|collab(?:oration)?)\b/;

const deadlinePattern =
  /\b(deadline|due by|by friday|by monday|tomorrow|today|eod|end of day|by (?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d{1,2})\b|(?:\u7de0\u5207|\u671f\u9650|\u307e\u3067)/;

const passiveImportantNoticePattern =
  /\b(order confirmation|your order|order number|shipment|shipping|delivery|account unlocked|has been unlocked|account locked|security notice|account notice|receipt|invoice|payment receipt|billing receipt|bank transfer|wire transfer|transfer suspension|service suspension|policy change|pull request|commented on this pull request|review requested)\b|(?:\u3054\u6ce8\u6587|\u6ce8\u6587\u5185\u5bb9|\u6ce8\u6587\u756a\u53f7|\u30a2\u30ab\u30a6\u30f3\u30c8(?:\u304c|\u306e)?(?:\u30ed\u30c3\u30af|\u5229\u7528\u505c\u6b62|\u5229\u7528\u5236\u9650|\u505c\u6b62|\u5236\u9650)|\u30ed\u30c3\u30af\u89e3\u9664|\u30bb\u30ad\u30e5\u30ea\u30c6\u30a3(?:\u8b66\u544a|\u901a\u77e5|\u30a2\u30e9\u30fc\u30c8|\u4e0a\u306e\u91cd\u8981\u306a\u304a\u77e5\u3089\u305b)|\u9818\u53ce|\u8acb\u6c42|\u652f\u6255|\u914d\u9001|\u51fa\u8377)|(?:(?:\u632f\u8fbc|\u9001\u91d1|\u91d1\u878d\u6a5f\u95a2|\u9280\u884c).*(?:\u4f11\u6b62|\u505c\u6b62|\u5909\u66f4|\u5236\u9650)|(?:\u4f11\u6b62|\u505c\u6b62|\u5909\u66f4|\u5236\u9650).*(?:\u632f\u8fbc|\u9001\u91d1|\u91d1\u878d\u6a5f\u95a2|\u9280\u884c))/;

const authenticationCodePattern =
  /\b(?:verification code|authentication code|one[- ]time (?:password|code)|otp)\b|(?:\u8a8d\u8a3c\u30b3\u30fc\u30c9|\u8a8d\u8a3c\u756a\u53f7|\u30ef\u30f3\u30bf\u30a4\u30e0\u30d1\u30b9\u30ef\u30fc\u30c9)/i;

const authenticationCodeContextPattern =
  /\b(?:log ?in|sign ?in|new registration|register|registration|verify your account)\b|(?:\u30ed\u30b0\u30a4\u30f3|\u65b0\u898f\u767b\u9332|\u672c\u4eba\u78ba\u8a8d)/i;

const authenticationCodeValuePattern =
  /(?:verification|authentication|one[- ]time|otp|\u8a8d\u8a3c)\D{0,24}\b\d{4,8}\b|(?:\u8a8d\u8a3c\u30b3\u30fc\u30c9|\u8a8d\u8a3c\u756a\u53f7)\D{0,24}\d{4,8}/i;

const authenticationCodeExpiryPattern =
  /\b(?:expires?|valid (?:for|until)|minutes?)\b|(?:\u6709\u52b9\u671f\u9593|\u767a\u884c\u304b\u3089\d+\u5206)/i;

const strongerAccountIncidentPattern =
  /\b(?:account locked|account suspended|unusual sign[- ]?in|suspicious login|password reset|payment (?:failed|problem|blocked)|payout (?:failed|problem|blocked))\b|(?:\u30a2\u30ab\u30a6\u30f3\u30c8(?:\u304c|\u306e)?(?:\u30ed\u30c3\u30af|\u5229\u7528\u505c\u6b62|\u5229\u7528\u5236\u9650)|\u4e0d\u5be9\u306a\u30ed\u30b0\u30a4\u30f3|\u30d1\u30b9\u30ef\u30fc\u30c9\u30ea\u30bb\u30c3\u30c8)/i;

function hasBulkListSignal(event: EmailRelevanceInput) {
  if (event.listId?.trim()) return true;
  if (event.listUnsubscribe?.trim()) return true;
  return (event.bulkIndicators ?? []).some((indicator) =>
    /\b(list|bulk|unsubscribe|precedence|mailing)\b/i.test(indicator),
  );
}

function hasDirectHumanSender(event: EmailRelevanceInput, text: string) {
  if (!event.from?.trim()) return false;
  if (noReplySenderPattern.test(text)) return false;
  if (
    /\b(no[-_ ]?reply|do[-_ ]?not[-_ ]?reply|mailer-daemon|postmaster|notification|newsletter|digest|marketing|support@|security@)\b/i.test(
      event.from,
    )
  ) {
    return false;
  }
  return true;
}

// A newly issued account identifier or completed account registration is
// recipient-specific credential context (e.g. a government portal user ID).
const accountCredentialIdPattern =
  /(?:利用者|ユーザー?|ログイン|会員|お客様)\s*(?:id|番号)\s*(?:は)?\s*[:：]?\s*[a-z0-9][a-z0-9._@-]{3,}|\b(?:user ?(?:name|id)|login id|account (?:id|number)|member(?:ship)? (?:id|number)|customer (?:id|number))\s*[:：#]\s*[a-z0-9][a-z0-9._@-]{3,}/;

const accountRegistrationCompletedPattern =
  /(?:利用者|ユーザー?|アカウント|会員)(?:情報)?(?:が|を|の)?(?:登録|作成|発行)(?:されました|しました|が完了|を完了|完了)|\b(?:your )?account (?:has been|was) (?:created|registered|activated)\b|\bregistration (?:is |has been )?(?:complete|completed|successful)\b/;

export function isAccountCredentialNotice(
  event: EmailRelevanceInput,
  text = meaningfulEmailText(event),
) {
  const normalized = text.normalize("NFKC");
  return accountCredentialIdPattern.test(normalized) ||
    accountRegistrationCompletedPattern.test(normalized);
}

function isPassiveImportantNotice(
  event: EmailRelevanceInput,
  text = meaningfulEmailText(event),
) {
  if (isRecipientScopedTransactionalNotice(event, text)) return true;
  if (
    isAccountCredentialNotice(event, text) &&
    !hasPromotionalContent(text) &&
    !broadcastEditorialPattern.test(text)
  )
    return true;
  if (strongerAccountIncidentPattern.test(event.subject)) return true;
  if (!passiveImportantNoticePattern.test(text)) return false;
  if (hasPromotionalContent(text) || broadcastEditorialPattern.test(text))
    return false;
  return true;
}

const passiveImportantDirectTaskPattern =
  /\b(action required|please complete|please review|review this|upload|submit|fill out|fill in|payment failed|payment problem|pay now|update payment|confirm your payment|verify your|complete your)\b|(?:\u52e4\u52d9\u5165\u529b|\u63d0\u51fa|\u7533\u8acb)/;

function hasDirectTaskForPassiveImportantNotice(text: string) {
  const normalized = text
    .replace(/\bpull[- ]request\b/g, "pullrequest")
    .replace(/\bsign in\b/g, "signin")
    .replace(/\blog in\b/g, "login");
  return (
    passiveImportantDirectTaskPattern.test(normalized) ||
    directHumanReplyRequestPattern.test(normalized) ||
    casualHumanRequestPattern.test(normalized)
  );
}

export function isRecipientScopedAuthenticationCode(
  event: EmailRelevanceInput,
) {
  const text = meaningfulEmailText(event);
  if (!authenticationCodePattern.test(text)) return false;
  if (hasBulkListSignal(event) || classifyEmailBroadcast(event).broadcast)
    return false;
  if (strongerAccountIncidentPattern.test(text)) return false;
  if (
    strongWorkSignalPattern.test(text) &&
    workTaskActionPattern.test(text) &&
    hasDirectTaskForPassiveImportantNotice(text)
  )
    return false;
  return (
    authenticationCodeContextPattern.test(text) ||
    (authenticationCodeValuePattern.test(text) &&
      authenticationCodeExpiryPattern.test(text))
  );
}

const signInLinkSubjectPattern =
  /^(?:(?:your )?(?:(?:one[- ]time|secure) )?(?:sign[ -]?in|log[ -]?in|magic) link\b|(?:sign[ -]?in|log[ -]?in)(?: to .{1,120}?)? request(?:ed)?\b)/;

const signInSubjectPattern = /^(?:sign[ -]?in|log[ -]?in) to .{1,120}$/;
const signInRequestContextPattern = /\b(?:received (?:a |your )?request to|if you (?:did not|didn't) request (?:it|this|a|the))\b/;

const signInLinkInstructionPattern =
  /\b(?:(?:click|tap|use|follow|open) (?:on )?(?:(?:the|this|your) )?(?:(?:secure|one[- ]time|sign[ -]?in|log[ -]?in) )?(?:link|button|here|below)|(?:using|with) (?:the|this) link)\b/;

function isRecipientScopedSignInLink(event: EmailRelevanceInput) {
  const subject = event.subject.normalize("NFKC").trim().toLowerCase();
  const explicitLinkSubject = signInLinkSubjectPattern.test(subject);
  if (event.listId?.trim() || (!explicitLinkSubject && !signInSubjectPattern.test(subject))) return false;
  if (broadcastEditorialPattern.test(subject) || hasPromotionalContent(subject)) return false;

  const body = meaningfulEmailBody(event);
  return /\b(?:sign[ -]?in|log[ -]?in)\b/.test(body) &&
    signInLinkInstructionPattern.test(body) &&
    (explicitLinkSubject || signInRequestContextPattern.test(body));
}

export function classifyEmailBroadcast(
  event: EmailRelevanceInput,
): EmailBroadcastClassification {
  const text = searchableEmailText(event);
  const meaningfulText = meaningfulEmailText(event);
  const signals: string[] = [];
  let score = 0;
  const addSignal = (signal: string, weight: number) => {
    if (signals.includes(signal)) return;
    signals.push(signal);
    score += weight;
  };

  if (event.listId?.trim()) addSignal("list_id", 3);
  if (event.listUnsubscribe?.trim()) addSignal("list_unsubscribe", 3);
  for (const indicator of event.bulkIndicators ?? []) {
    if (/\b(list|bulk|unsubscribe|precedence|mailing)\b/i.test(indicator)) {
      addSignal(`bulk_indicator:${indicator.toLowerCase()}`, 3);
    }
  }
  if (broadcastFooterPattern.test(text)) addSignal("broadcast_footer", 3);
  if (broadcastSenderPattern.test(text)) addSignal("broadcast_sender", 1);
  if (broadcastEditorialPattern.test(text))
    addSignal("newsletter_or_digest", 2);
  if (hasPromotionalContent(text)) addSignal("promotion_or_campaign", 2);
  if (noReplySenderPattern.test(text)) addSignal("automated_sender", 1);

  if (broadcastDigestDeliveryPattern.test(meaningfulText))
    addSignal("newsletter_delivery_copy", 2);
  const accountIssue = isRecipientScopedSignInLink(event) ||
    accountIssuePattern.test(meaningfulText) ||
    authenticationCodePattern.test(event.subject) ||
    /\b(?:verify (?:your )?email(?: address)?|(?:complete|confirm) (?:your )?(?:log ?in|sign ?in)|(?:log ?in|sign ?in) (?:notification|alert|confirmation))\b|ログイン(?:しました|を完了|通知)|サインイン(?:しました|通知)|認証コード|验证码|驗證碼/.test(event.subject.normalize("NFKC").toLowerCase());
  const recipientObligation =
    hasExistingRecipientObligation(event) ||
    broadcastPersonalActionExceptionPattern.test(meaningfulText) ||
    automatedWorkExceptionPattern.test(meaningfulText) ||
    recipientWorkflowRequestPattern.test(meaningfulText) ||
    isRecipientScopedTransactionalNotice(event, meaningfulText);
  const personalActionException = accountIssue || recipientObligation;
  const exceptionReason = accountIssue
    ? "Account/security exception."
    : recipientObligation ? "Personal action exception." : undefined;

  return {
    broadcast: score >= 2,
    signals,
    score,
    personalActionException,
    exceptionReason,
  };
}

const bulkMarketingContentPattern =
  /\b(?:sale|discount|coupon|gift|offer|campaign|promo|promotion|deal|bargain|free shipping|new arrivals?|special price|limited time|price)\b|(?:価格|税込|商品|ギフト|フェア|セール|割引|クーポン|キャンペーン|新商品|特価|お買い得|お得|ポイント|メールマガジン|配信停止|購読)/i;

/** Bulk marketing with no recipient-specific transaction or obligation is FYI. */
export function isBulkPromotionalNotice(event: EmailRelevanceInput): boolean {
  const broadcast = classifyEmailBroadcast(event);
  if (!broadcast.broadcast || broadcast.personalActionException) return false;
  const text = meaningfulEmailText(event);
  if (isRecipientScopedTransactionalNotice(event, text)) return false;
  return bulkMarketingContentPattern.test(text) || bulkMarketingContentPattern.test(event.subject);
}

export function hasRecipientObligationOrRequest(event: EmailRelevanceInput) {
  return hasExistingRecipientObligation(event) || hasDirectRecipientRequest(event);
}

export function classifyEmailWorkRelevance(
  event: EmailRelevanceInput,
): EmailWorkRelevance {
  const text = meaningfulEmailText(event);
  const broadcast = classifyEmailBroadcast(event);
  const automatedGeneric =
    broadcast.broadcast ||
    genericAutomatedPattern.test(text) ||
    noReplySenderPattern.test(text) ||
    hasBulkListSignal(event);
  const accountIssue = accountIssuePattern.test(text);
  const platformOperational =
    platformOperationalSenderPattern.test(text) &&
    platformOperationalIssuePattern.test(text);
  const passiveImportantNotice = isPassiveImportantNotice(event, text);
  const strongWorkSignal = strongWorkSignalPattern.test(text);
  const audienceBusinessSignal =
    audienceBusinessSignalPattern.test(text) &&
    audienceWorkContextPattern.test(text);
  const automatedWorkException =
    automatedWorkExceptionPattern.test(text) ||
    broadcast.personalActionException;
  const explicitWorkSignal =
    strongWorkSignal || audienceBusinessSignal || automatedWorkException;
  const directWorkRequest =
    workRequestPattern.test(text) &&
    (schedulingPattern.test(text) ||
      commercialPattern.test(text) ||
      strongWorkSignal ||
      audienceBusinessSignal ||
      workTaskActionPattern.test(text));
  const casualHumanRequest =
    !automatedGeneric && casualHumanRequestPattern.test(text);
  const directHumanMail =
    !automatedGeneric &&
    !broadcast.broadcast &&
    hasDirectHumanSender(event, text);

  if (platformOperational) {
    return {
      relevant: true,
      reason: "Automated platform workflow notification.",
      automatedGeneric,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  if (accountIssue) {
    return {
      relevant: true,
      reason: "Important account or platform issue.",
      automatedGeneric,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  if (passiveImportantNotice) {
    return {
      relevant: true,
      reason: "Important account, order, or financial notice.",
      automatedGeneric,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  if (broadcast.broadcast && !broadcast.personalActionException) {
    return {
      relevant: false,
      reason: "Broadcast email with no personal action request.",
      automatedGeneric: true,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  if (automatedGeneric && !automatedWorkException) {
    return {
      relevant: false,
      reason: "Generic automated or newsletter email.",
      automatedGeneric,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  if (
    explicitWorkSignal ||
    directWorkRequest ||
    casualHumanRequest ||
    directHumanMail
  ) {
    return {
      relevant: true,
      reason:
        casualHumanRequest && !explicitWorkSignal && !directWorkRequest
          ? "Direct human request."
          : directHumanMail && !explicitWorkSignal && !directWorkRequest
            ? "Direct human email."
            : "Personal work signal.",
      automatedGeneric,
      accountIssue,
      platformOperational,
      passiveImportantNotice,
    };
  }

  return {
    relevant: false,
    reason: "No personal work relevance signal.",
    automatedGeneric,
    accountIssue,
    platformOperational,
    passiveImportantNotice,
  };
}


/** Routine transaction updates are informational even when their footer contains CTAs.
 * Exceptions are recipient-specific failures, outstanding payments or concrete obligations.
 */
export function isNoActionAcknowledgement(event: EmailRelevanceInput): boolean {
  const text = latestEmailText(event.text).trim().toLowerCase();
  return /^(?:(?:thanks|thank you|received|got it|noted|understood|okay|ok|了解です|承知しました|ありがとうございます|收到|谢谢|謝謝|好的)[\s.!。！,，、]*)+$/.test(text);
}

/** Routine credit-card statements, available invoices, and upcoming scheduled auto-debit reminders with no failure or suspension risk. */
export function isRoutineScheduledBillingNotice(event: EmailRelevanceInput): boolean {
  const rawBody = event.text || (event.html ?? "").replace(/<blockquote[\s\S]*?<\/blockquote>/gi, " ").replace(/<[^>]+>/g, " ");
  return isRoutineScheduledBillingText({
    subject: event.subject,
    body: latestEmailText(rawBody),
  });
}

export function transactionalAttention(event: EmailRelevanceInput): "update" | "action" | null {
  const subject = (event.subject ?? "").replace(/^\uFEFF/, "").normalize("NFKC").toLowerCase();
  const body = latestEmailText(event.text || (event.html ?? "").replace(/<blockquote[\s\S]*?<\/blockquote>/gi, " ").replace(/<[^>]+>/g, " ")).normalize("NFKC").toLowerCase();
  const cleanedBody = stripBillingDisclaimers(body);
  const text = `${subject} ${cleanedBody}`;
  // Transaction evidence must describe the notice, not a footer or a long discussion.
  const notice = `${subject} ${cleanedBody.trim().slice(0, 240)}`;
  const transaction = /\b(order|package|parcel|shipment|shipping|delivery|receipt|payment|invoice)\b|配送|配達|出荷|発送|お届け|ご注文|領収|支払|決済|包裹|送达|送達|订单|訂單|付款|支付/.test(notice);
  if (!transaction) return null;
  if (isRoutineScheduledBillingText({ subject, body: cleanedBody })) return null;
  const exception = /\b(?:delivery|payment|charge|transaction) (?:has )?(?:failed|declined)|\b(?:could not|unable to|cannot) deliver\b|\b(?:arrange|schedule|book) (?:a )?redelivery\b|\b(?:payment|invoice|balance) (?:is )?(?:due|overdue|outstanding|unpaid)\b|\b(?:pay now|update (?:your )?payment|confirm (?:your )?payment|customs (?:fee|payment)|signature required)\b|再配達|配達でき|配送失敗|支払い.{0,10}(?:失敗|必要|期限)|決済.{0,10}(?:失敗|エラー)|未払い|配送失败|配送失敗|无法送达|無法送達|支付失败|支付失敗|付款失败|付款失敗|待支付|待付款/.test(text);
  if (exception) return "action";
  const routine = /\b(?:delivered|shipped|dispatched|out for delivery|arriving|will arrive|estimated delivery|delivery update|on (?:its|the) way|order confirmation|order (?:is |has been )?(?:confirmed|received)|payment (?:received|successful|complete)|payment receipt|order receipt|your receipt|paid invoice)\b|配達完了|配達済み|配達しました|配送完了|出荷しました|発送しました|発送されました|発送済み|注文済み|出荷済み|配達中|配送中|配送予定|お届け予定|お届けしました|領収書|支払い完了|決済完了|已送达|已送達|配送完成|已发货|已發貨|派送中|支付成功|付款成功/.test(notice);
  if (!routine) return null;
  // A routine notice may also contain a genuine unrelated request. Do not silence it.
  const required = /\b(?:action required|you must|you need to|please (?:submit|sign|upload|pay)|complete your|verify your)\b|(?:提出|署名|支払)(?:して|を).{0,8}(?:ください|必要)|(?:请|請)(?:提交|签署|簽署|支付)/.test(cleanedBody);
  return required ? "action" : "update";
}

function hasExistingRecipientObligation(event: EmailRelevanceInput): boolean {
  if (hasCommittedRecipientObligation(event)) return true;
  const body=meaningfulEmailText(event).normalize("NFKC").toLowerCase();
  const subject=event.subject.normalize("NFKC").toLowerCase();
  if (/登録結果|registration results?|result announcements|ご利用中|更新お手続き|有効期限.{0,12}(?:切れ|終了)|your (?:subscription|discount|plan).{0,40}(?:expir|renew|price|end)/.test(subject)) return true;
  if (/course registration|科目登録/.test(subject) && !/if you (?:wish|want|would like) to (?:register|enrol)|optional course|選択履修希望|履修を希望|受講を希望/.test(body)) return true;
  return /\b(?:dear applicant|you (?:have been|were|are) (?:selected|accepted|registered)|your (?:registration|application|booking|appointment)|you must|you (?:are required|need) to|mandatory|compulsory|timesheets?|payroll|working hours|payment (?:failed|due|overdue)|invoice (?:due|overdue))\b|勤務|雇用条件|給与|要対応|必須|当選|参加確定|選考結果|問診|未払い|お支払いに失敗|参加.{0,30}キャンセル|participation.{0,60}cancel/.test(body);
}

/** An invitation to opt in is not an existing obligation. Require both a bulk
 * delivery signal and an optional announcement headline; direct invitations and
 * commitments such as selected-applicant RSVPs remain eligible for attention. */
export function isOptionalBroadcastNotice(event: EmailRelevanceInput): boolean {
  const subject=event.subject.normalize("NFKC").toLowerCase();
  const bulk=hasBulkListSignal(event) || hasBulkAnnouncementAudience(event) || classifyEmailBroadcast(event).broadcast || /@(?:list|lists)\./.test(event.from.toLowerCase());
  if (!bulk) return false;
  if (accountIssuePattern.test(subject) || authenticationCodePattern.test(subject) || recipientTransactionalSubjectPattern.test(subject)) return false;
  if (hasDirectRecipientRequest(event) || hasCommittedRecipientObligation(event)) return false;
  if (isOptionalOpportunityAnnouncement(event)) return true;
  if (hasExistingRecipientObligation(event)) return false;
  // Account lifecycle and enrollment results are not optional invitations.
  if (/登録結果|registration results?|result announcements|ご利用中|更新お手続き|有効期限.{0,12}(?:切れ|終了)|your (?:subscription|discount|plan).{0,40}(?:expir|renew|price|end)/.test(subject)) return false;
  if (/course registration|科目登録/.test(subject)) {
    const body=meaningfulEmailText(event).normalize("NFKC").toLowerCase();
    return /if you (?:wish|want|would like) to (?:register|enrol)|optional course|選択履修希望|履修を希望|受講を希望/.test(body);
  }
  return hasPromotionalContent(subject) || /\b(?:free trial|seminar|webinar|workshop announcement|event announcement|course registration|information session|job fair)\b|無料体験|セミナー|イベント.{0,12}案内|開催(?:の)?(?:ご)?案内|開催のお知らせ|説明会|科目登録/.test(subject);
}

export function fallbackEmailTriageV2(
  event: EmailRelevanceInput,
  options: { verificationMatched: boolean; providerConfirmation: boolean },
): EmailTriageClassification {
  if (options.verificationMatched || options.providerConfirmation) {
    return {
      queue: "fyi",
      priority: "low",
      disposition: "system_hidden",
      flags: [],
      reason: "System setup email.",
      source: "system",
      summary: options.providerConfirmation
        ? "Gmail forwarding confirmation received."
        : "Forwarding setup message received.",
      suggestedAction: options.providerConfirmation
        ? "Confirm the address in Gmail, turn forwarding on, save changes, then verify in Albarque."
        : "Forwarding test received. Email setup is verified.",
      labelSlugs: [],
      systemReason: "email_setup",
    };
  }

  // Gmail's own classification is a strong signal - respect it before any
  // text heuristics run. SPAM is unrecoverable; the user can override
  // individual messages but otherwise these stay out of the active inbox.
  const gmailLabels = event.gmailLabels ?? [];
  if (gmailLabels.includes("SPAM")) {
    return {
      queue: "fyi",
      priority: "low",
      disposition: "spam",
      flags: [],
      reason: "Gmail labelled this message as spam.",
      source: "gmail_label",
      summary: event.subject || "Routed email",
      suggestedAction: defaultSuggestedActionForQueue("fyi", "spam"),
      labelSlugs: ["spam"],
    };
  }

  const text = meaningfulEmailText(event);
  const actionText = cleanEmailTextForSemanticMatching(latestEmailText(event.text)).toLowerCase();
  if (
    clearSpamPattern.test(text) &&
    !/\b(reply|question|invoice|contract|refund|urgent|account|security alert)\b/.test(
      text,
    )
  ) {
    return {
      queue: "fyi",
      priority: "low",
      disposition: "spam",
      flags: [],
      reason: "Clear deterministic spam signal.",
      source: "fallback",
      summary: event.subject || "Routed email",
      suggestedAction: defaultSuggestedActionForQueue("fyi", "spam"),
      labelSlugs: [],
    };
  }

  if (
    authenticationCodePattern.test(text) &&
    (hasBulkListSignal(event) || classifyEmailBroadcast(event).broadcast)
  ) {
    return {
      queue: "fyi",
      priority: "low",
      disposition: "inbox",
      flags: [],
      reason: "Bulk or newsletter email discussing authentication codes.",
      source: "fallback",
      summary: event.subject || "Routed email",
      suggestedAction: defaultSuggestedActionForQueue("fyi", "inbox"),
      labelSlugs: [],
    };
  }

  if (isRecipientScopedAuthenticationCode(event)) {
    return {
      queue: "review",
      priority: "high",
      disposition: "inbox",
      flags: ["security"],
      reason: "Recipient-scoped authentication code.",
      source: "fallback",
      summary: event.subject || "Authentication code",
      suggestedAction:
        "Use this code only if you requested the sign-in or registration.",
      labelSlugs: [],
    };
  }

  if (!gmailLabels.includes("TRASH") && isRecipientScopedSignInLink(event)) {
    return {
      queue: "review",
      priority: "medium",
      disposition: "inbox",
      flags: ["security"],
      reason: "Recipient-specific sign-in link.",
      source: "fallback",
      summary: event.subject,
      suggestedAction: "Use this link only if you requested the sign-in.",
      labelSlugs: [],
      deterministic: "sign_in_link",
    };
  }

  if (isBotReviewStatusUpdate(event)) return {
    queue: "fyi", priority: "low", disposition: "inbox", flags: [], source: "fallback",
    reason: "Automated review-worker status; no recipient action requested.", summary: event.subject,
    suggestedAction: "Read the final review when it arrives.", labelSlugs: ["update_automated"],
  };
  if (isOptionalBroadcastNotice(event)) return {
    queue: "fyi", priority: "low", disposition: "inbox", flags: [], source: "fallback",
    reason: "Optional broadcast announcement; no existing recipient obligation.", summary: event.subject,
    suggestedAction: "Read or opt in if useful.", labelSlugs: [],
  };
  if (isNoActionAcknowledgement(event)) return {
    queue: "fyi", priority: "low", disposition: "inbox", flags: [], source: "fallback",
    reason: "Acknowledgement without a new request in the latest message.", summary: event.subject,
    suggestedAction: "No new action requested.", labelSlugs: [],
  };
  const transaction = transactionalAttention(event);
  if (transaction) return {
    queue: transaction === "update" ? "fyi" : "to_do", priority: transaction === "update" ? "low" : "medium",
    disposition: "inbox", flags: [], source: "fallback",
    reason: transaction === "update" ? "Routine transaction update; no recipient obligation." : "A transaction exception needs recipient attention.",
    summary: event.subject || "Transaction update",
    suggestedAction: transaction === "update" ? "No action requested." : "Review the transaction exception and complete the requested action.",
    labelSlugs: ["update_automated"],
  };

  if (isRecipientCollaborationInvitation(event)) return {
    queue: "review", priority: "medium", disposition: "inbox", flags: [], source: "fallback",
    reason: "A recipient-specific collaboration invitation requires review.", summary: event.subject,
    suggestedAction: "Review the invitation and any requested work.", labelSlugs: ["operations"],
  };

  const relevance = classifyEmailWorkRelevance(event);
  if (!relevance.relevant) {
    const disposition: EmailTriageDisposition = "inbox";
    return {
      queue: "fyi",
      priority: "low",
      disposition,
      flags: [],
      reason: relevance.automatedGeneric
        ? `${relevance.reason} Routed to FYI by deterministic fallback triage.`
        : `${relevance.reason} Kept visible in FYI pending LLM confirmation.`,
      source: "fallback",
      summary: event.subject || "Routed email",
      suggestedAction: defaultSuggestedActionForQueue("fyi", disposition),
      labelSlugs: [],
    };
  }

  const flags: EmailTriageFlag[] = [];
  const labelSlugs = new Set<string>();
  let queue: EmailTriageQueue = "fyi";
  let disposition: EmailTriageDisposition = "inbox";
  const casualDirectOnly = relevance.reason === "Direct human request.";
  const directHumanOnly = relevance.reason === "Direct human email.";
  // Official system names (e.g. "在留申請オンラインシステム") must not turn an
  // account-credential notice into a task; it is review context.
  const passiveImportantDirectTask =
    hasDirectTaskForPassiveImportantNotice(text) &&
    !isAccountCredentialNotice(event, text);

  const concreteSecurityEvent =
    /\b(phishing|malware|password reset|security alert|unusual sign[- ]?in|2fa|two-factor|suspicious login|account locked|account unlocked|has been unlocked)\b/.test(
      text,
    );
  const explicitRecipientTask = hasExplicitRecipientTaskRequest(actionText);
  const corroboratedTaskContext =
    explicitRecipientTask ||
    (strongWorkSignalPattern.test(text) && workTaskActionPattern.test(actionText));

  if (!relevance.platformOperational && concreteSecurityEvent) {
    flags.push("security");
  }
  if (
    !relevance.platformOperational &&
    deadlinePattern.test(text) &&
    (concreteSecurityEvent || corroboratedTaskContext)
  ) {
    flags.push("deadline");
  }
  if (!relevance.platformOperational && hasRecipientScopedRiskSignal(text)) {
    flags.push("risk");
  }

  if (
    /\b(spam|phishing)\b/.test(text) &&
    !/\b(reply|question|invoice|contract|refund|urgent|account|security alert)\b/.test(
      text,
    )
  ) {
    disposition = "spam";
    queue = "fyi";
  } else if (relevance.platformOperational) {
    queue = "review";
  } else if (relevance.passiveImportantNotice && !passiveImportantDirectTask) {
    queue = "review";
  } else if (relevance.passiveImportantNotice && passiveImportantDirectTask) {
    queue = "to_do";
  } else if (
    !relevance.platformOperational &&
    (workTaskActionPattern.test(actionText) || explicitRecipientTask) &&
    (!relevance.automatedGeneric || explicitRecipientTask)
  ) {
    queue = "to_do";
  } else if (
    !relevance.platformOperational &&
    (directHumanReplyRequestPattern.test(actionText) ||
      casualHumanRequestPattern.test(actionText))
  ) {
    queue = "needs_reply";
  } else if (
    !relevance.platformOperational &&
    /\b(to do|action required|please complete|please review|review this|upload|sign|submit|verify)\b/.test(
      actionText,
    )
  ) {
    queue = "to_do";
  } else if (/\b(waiting|following up|follow up|checking in)\b/.test(text)) {
    // These words do not establish who owes the next action.
    queue = "review";
  } else if (flags.length > 0) {
    queue = "review";
  } else if (directHumanOnly) {
    queue = "review";
  } else if (relevance.passiveImportantNotice) {
    queue = "review";
  }

  if (relevance.platformOperational) {
    labelSlugs.add("operations");
    labelSlugs.add("update_automated");
  } else if (relevance.accountIssue) {
    labelSlugs.add("operations");
    labelSlugs.add("issue_support");
    labelSlugs.add("update_automated");
    if (queue === "fyi") queue = "review";
  } else if (relevance.passiveImportantNotice) {
    labelSlugs.add("operations");
    labelSlugs.add("update_automated");
    if (
      /\b(invoice|receipt|payment|billing|bank|transfer)\b|(?:\u9818\u53ce|\u8acb\u6c42|\u652f\u6255|\u632f\u8fbc|\u9001\u91d1|\u9280\u884c)/.test(
        text,
      )
    ) {
      labelSlugs.add("money_contracts");
    }
    if (queue === "fyi") queue = "review";
  } else if (
    !casualDirectOnly &&
    /\b(book|booking|deal|sponsor|partner|collab|collaboration|quote|rate|proposal|opportunity|grant|invitation)\b/.test(
      text,
    )
  ) {
    labelSlugs.add("opportunity");
    if (queue === "fyi") queue = "review";
  }
  if (
    !casualDirectOnly &&
    !relevance.platformOperational &&
    !relevance.accountIssue &&
    /\b(call|meeting|schedule|calendar|available|availability)\b/.test(text)
  ) {
    labelSlugs.add("scheduling");
    if (queue === "fyi") queue = "review";
  }
  if (
    !casualDirectOnly &&
    !relevance.platformOperational &&
    !relevance.accountIssue &&
    /\b(invoice|receipt|payment|contract|rate|budget|tax|legal|rights|quote|payroll|payout|wages?|salary)\b/.test(
      text,
    )
  ) {
    labelSlugs.add("money_contracts");
    if (queue === "fyi") queue = "review";
  }
  if (
    !casualDirectOnly &&
    !relevance.platformOperational &&
    !relevance.accountIssue &&
    (/\b(admin|account|verification|login|access|file|folder|attachment|shipping|fulfillment|employment|work(?:ing)? hours?|timesheets?|payroll|university|school|faculty|department|forms?|approval)\b/.test(
      text,
    ) ||
      /(?:\u52e4\u52d9\u5165\u529b|\u52e4\u52d9|\u6388\u696dta|\u9ad8\u5ea6\u6388\u696dta|\u30ab\u30ea\u30ad\u30e5\u30e9\u30e0ta|\u81e8\u6642\u96c7\u7528|\u627f\u8a8d|\u7533\u8acb|\u4e8b\u52d9\u6240)/.test(
        text,
      ))
  ) {
    labelSlugs.add("operations");
  }
  if (
    !casualDirectOnly &&
    !relevance.platformOperational &&
    !relevance.accountIssue &&
    /\b(complaint|error|issue|support|cancel|refund|problem|blocked)\b/.test(
      text,
    )
  ) {
    labelSlugs.add("issue_support");
  }
  if (
    !casualDirectOnly &&
    !relevance.platformOperational &&
    !relevance.accountIssue &&
    /\b(newsletter|unsubscribe|receipt|notification|alert|digest|report|automated)\b/.test(
      text,
    )
  ) {
    labelSlugs.add("update_automated");
  }

  return {
    queue,
    priority:
      queue === "needs_reply" &&
      casualHumanRequestPattern.test(actionText) &&
      flags.length === 0 &&
      labelSlugs.size === 0
        ? "medium"
        : defaultPriorityForTriage(queue, flags, labelSlugs),
    disposition,
    flags,
    reason: "Deterministic fallback triage.",
    source: "fallback",
    summary: event.subject || "Routed email",
    suggestedAction: defaultSuggestedActionForQueue(queue, disposition),
    labelSlugs: Array.from(labelSlugs),
  };
}

export function deterministicBroadcastTriageDecision(
  event: EmailRelevanceInput,
): {
  classification: EmailTriageClassification;
  broadcast: EmailBroadcastClassification;
} | null {
  const broadcast = classifyEmailBroadcast(event);
  if (!broadcast.broadcast || broadcast.personalActionException) return null;

  const relevance = classifyEmailWorkRelevance(event);
  if (
    relevance.relevant ||
    relevance.accountIssue ||
    relevance.platformOperational
  )
    return null;

  const classification = fallbackEmailTriageV2(event, {
    verificationMatched: false,
    providerConfirmation: false,
  });
  if (
    classification.disposition !== "inbox" ||
    classification.queue !== "fyi" ||
    classification.priority !== "low" ||
    classification.flags.length > 0 ||
    classification.labelSlugs.length > 0
  ) {
    return null;
  }

  return {
    classification: {
      ...classification,
      reason: `${relevance.reason} LLM skipped by deterministic broadcast triage.`,
    },
    broadcast,
  };
}

export function shouldSkipLlmEmailTriage(
  event: EmailRelevanceInput,
  classification = fallbackEmailTriageV2(event, {
    verificationMatched: false,
    providerConfirmation: false,
  }),
): EmailLlmTriageSkipDecision {
  if (classification.source === "system") {
    return {
      skip: true,
      reason: "System/setup email is deterministic.",
      classification,
      evidence: [classification.reason],
    };
  }

  if (classification.deterministic === "sign_in_link") {
    return {
      skip: true,
      reason: classification.reason,
      classification,
      evidence: ["recipient_scoped_sign_in_link"],
    };
  }

  if (
    classification.disposition === "spam" &&
    /clear deterministic spam signal/i.test(classification.reason)
  ) {
    return {
      skip: true,
      reason: "Clear deterministic spam signal.",
      classification,
      evidence: [classification.reason],
    };
  }

  return {
    skip: false,
    reason: "Runtime triage required for actionable or uncertain mail.",
    classification,
    evidence: [classification.reason],
  };
}

export function fallbackTriageSignals(
  event: EmailRelevanceInput,
  classification: EmailTriageClassification,
): string[] {
  const broadcast = classifyEmailBroadcast(event);
  const relevance = classifyEmailWorkRelevance(event);
  const text = meaningfulEmailText(event);
  const branch =
    classification.disposition === "spam"
      ? "clear_spam"
      : classification.source === "system"
        ? "setup_or_system"
        : broadcast.broadcast && !broadcast.personalActionException
          ? "bulk_or_newsletter"
          : isRecipientScopedAuthenticationCode(event)
            ? "authentication_code"
            : classification.queue === "to_do"
              ? "direct_task"
              : classification.queue === "review"
                ? "review"
                : "fyi";
  const signals = ["Branch: " + branch.replaceAll("_", " ") + "."];
  if (broadcast.broadcast)
    signals.push("Broadcast cues: " + broadcast.signals.join(", ") + ".");
  if (relevance.accountIssue)
    signals.push("Recipient-scoped account or payment event detected.");
  if (hasExplicitRecipientTaskRequest(text))
    signals.push("Explicit request directed at the recipient detected.");
  if (hasRecipientScopedRiskSignal(text))
    signals.push("Recipient-scoped risk signal detected.");
  if (
    !hasRecipientScopedRiskSignal(text) &&
    /\b(?:risk|security|deadline)\b/i.test(text)
  ) {
    signals.push(
      "Editorial risk, security, or deadline words were not treated as focus signals.",
    );
  }
  return signals;
}

export function legacyToTriageV2(
  label: EmailTriageLabel | null | undefined,
  priority: EmailTriagePriority | null | undefined = "low",
  source: EmailTriageSource | null | undefined = "fallback",
): EmailTriageClassification {
  const normalizedLabel = normalizeLegacyTriageLabel(label);
  const flags: EmailTriageFlag[] = normalizedLabel === "risk" ? ["risk"] : [];
  const labelSlugs =
    normalizedLabel === "opportunity"
      ? ["opportunity"]
      : normalizedLabel === "scheduling"
        ? ["scheduling"]
        : normalizedLabel === "admin"
          ? ["operations"]
          : [];
  const queue: EmailTriageQueue =
    normalizedLabel === "needs_reply"
      ? "needs_reply"
      : normalizedLabel === "waiting_on_them"
        ? "waiting"
        : normalizedLabel === "admin"
          ? "to_do"
          : ["fyi", "spam", "trash", "setup"].includes(normalizedLabel)
            ? "fyi"
            : "review";
  const disposition: EmailTriageDisposition =
    normalizedLabel === "spam"
      ? "spam"
      : normalizedLabel === "trash"
        ? "trash"
        : normalizedLabel === "setup"
          ? "system_hidden"
          : "inbox";

  return {
    queue,
    priority: normalizeTriagePriority(priority, normalizedLabel),
    disposition,
    flags,
    reason: "Mapped from legacy triage payload.",
    source: normalizeTriageSource(source),
    summary: "",
    suggestedAction: defaultSuggestedActionForQueue(queue, disposition),
    labelSlugs,
    systemReason: normalizedLabel === "setup" ? "email_setup" : undefined,
  };
}

export function buildEmailTriageFromRow(
  row: EmailMessageTriageRow,
  labels: EmailLabelSummary[] = [],
): EmailTriageV2 {
  const queue = normalizeTriageQueue(row.triage_queue) ?? "review";
  const disposition =
    normalizeStoredDisposition(row.triage_disposition) ?? "inbox";
  const confirmation = readConfirmedRequestReason(row.triage_reason);
  const applied = labels.filter(
    (label) =>
      label.assignmentState === "applied" ||
      label.assignmentState === undefined,
  );
  const suggested = labels.filter(
    (label) => label.assignmentState === "suggested",
  );
  const dismissed = labels.filter(
    (label) => label.assignmentState === "dismissed",
  );

  return {
    queue,
    priority: normalizeTriagePriority(row.triage_priority),
    disposition,
    flags: normalizeTriageFlags(row.triage_flags),
    dueAt: row.triage_due_at ?? undefined,
    nextCheckAt: row.conversation_next_check_at ?? undefined,
    ...(disposition === "archived" && confirmation ? { confirmedRequest: true } : {}),
    confirmedRequest: disposition === "archived" && Boolean(confirmation) || undefined,
    confidence:
      typeof row.triage_confidence === "number"
        ? row.triage_confidence
        : undefined,
    reason:
      confirmation?.reason || row.triage_reason?.trim() ||
      row.triage_summary?.trim() ||
      "Email triage metadata.",
    summary: row.triage_summary?.trim() || row.subject || "Routed email",
    suggestedAction:
      row.triage_suggested_action?.trim() ||
      defaultSuggestedActionForQueue(queue, disposition),
    labels: applied,
    suggestedLabels: suggested,
    dismissedLabels: dismissed,
    source: normalizeTriageSource(row.triage_source),
    fallbackSignals: readFallbackTriageSignals(row.triage_decision_evidence),
    reviewState: emailReviewState(row),
    policyGuardReason: readPolicyGuardReason(row.triage_decision_evidence),
    ...(readBulkByRules(row.triage_decision_evidence) ? { bulkByRules: true as const } : {}),
    // Rows written before migration 0019 hold the note in their reason instead.
    ...(asRecord(row.triage_decision_evidence).trashGuard === true ? { trashGuarded: true as const } : {}),
    ...readRuleExclusion(row.triage_decision_evidence),
    userLockedFields: normalizeLockedFields(row.triage_user_locked_fields),
    version: row.triage_version ?? 1,
    updatedAt: row.triage_updated_at ?? undefined,
  };
}

function readRuleExclusion(evidence: unknown): { ruleExcluded?: { from: MailStatus; to: MailStatus } } {
  const note = asRecord(asRecord(evidence).ruleExclusion);
  const statuses = new Set(["suggestions", "important", "waiting", "fyi", "done"]);
  return typeof note.from === "string" && typeof note.to === "string" && statuses.has(note.from) && statuses.has(note.to)
    ? { ruleExcluded: { from: note.from as MailStatus, to: note.to as MailStatus } }
    : {};
}

function emailReviewState(row: EmailMessageTriageRow): NonNullable<EmailTriageV2["reviewState"]> {
  if (row.matched_rule_id || row.classifier_source === "user_rule") return "rule";
  if (row.matched_organization_rule_id || row.classifier_source === "organization_rule") return "organization_rule";
  if (row.triage_source === "user") return "edited";
  const evidence = asRecord(row.triage_decision_evidence);
  if (evidence.reviewState === "delayed" || evidence.reviewState === "paused" || evidence.reviewState === "not_required") return evidence.reviewState;
  if (row.classifier_source === "agent" || row.triage_source === "agent") return "completed";
  if (evidence.reviewState === "completed") return "completed";
  if (Array.isArray(evidence.evidence) && evidence.evidence.some(value =>
    typeof value === "string" && /LLM_BLOCKED|LLM_UNCERTAIN|Runtime returned no email triage/.test(value))) return "delayed";
  if (evidence.skippedLlm === true) return /paused/i.test(String(evidence.skipReason ?? "")) ? "paused" : "not_required";
  if (evidence.needsLlmConfirmation === true) return "pending";
  return "initial";
}

function readFallbackTriageSignals(value: unknown): string[] | undefined {
  const signals = asRecord(value).fallbackSignals;
  if (!Array.isArray(signals)) return undefined;
  const normalized = signals.filter(
    (signal): signal is string =>
      typeof signal === "string" && signal.trim().length > 0,
  );
  return normalized.length > 0 ? normalized : undefined;
}

/** Rules settled this as bulk mail: the deterministic broadcast path records its signals. */
function readBulkByRules(value: unknown) {
  const signals = asRecord(value).broadcastSignals;
  return Array.isArray(signals) && signals.length > 0;
}

function readPolicyGuardReason(value: unknown): string | undefined {
  const reason = asRecord(value).policyGuard;
  return typeof reason === "string" && reason.trim().length > 0
    ? reason
    : undefined;
}

export function isFocusEmailTriage(
  triage: Pick<
    EmailTriageV2,
    "queue" | "priority" | "flags" | "dueAt" | "disposition"
  >,
  now = new Date(),
) {
  if (triage.disposition !== "inbox") return false;
  if (triage.priority === "high" && triage.queue !== "fyi") return true;
  if (triage.flags.length > 0) return true;
  if (triage.dueAt) {
    const due = new Date(triage.dueAt);
    if (!Number.isNaN(due.getTime())) {
      const days = 1000 * 60 * 60 * 24 * 7;
      return due.getTime() <= now.getTime() + days;
    }
  }
  return false;
}

export function shouldAutoCreateEmailWorkPacketFromTriage(
  triage: Pick<EmailTriageV2, "queue" | "disposition" | "labels"> &
    Partial<Pick<EmailTriageV2, "priority" | "flags">> & { dueAt?: string | null },
  sender?: Parameters<typeof emailSenderKind>[0],
  message?: Parameters<typeof confirmedFlightEmailText>[0],
) {
  if (triage.disposition !== "inbox") return false;
  if (message && confirmedFlightEmailText(message)) return true;
  const labelSlugs = new Set(triage.labels.map((label) => label.slug));
  // Company and system notices are not screened for proposals unless they carry a deadline
  // with a consequence; a dated booking or appointment notice (scheduling) can still become an event.
  if (
    sender &&
    emailSenderKind({ ...sender, triage: { flags: triage.flags ?? [], queue: triage.queue } }) === "automated" &&
    !labelSlugs.has("scheduling") &&
    !pressingNotice({ verificationMatched: sender.verificationMatched, triage })
  )
    return false;
  // Suggestions (needs_reply/to_do) are the screening pool. Review-only mail
  // (statements, notices, security alerts) stays in Inbox; it is screened only
  // when it concerns scheduling, where a calendar proposal is the useful outcome.
  // FYI and Waiting stay out unless the user asks explicitly.
  if (
    triage.queue !== "needs_reply" &&
    triage.queue !== "to_do" &&
    !(triage.queue === "review" && labelSlugs.has("scheduling"))
  )
    return false;
  const flags = triage.flags ?? [];
  const pressing =
    Boolean(triage.dueAt) || flags.includes("deadline") || flags.includes("risk");
  // Low-priority mail produced most unsolicited proposals; it needs a date or a risk.
  if (triage.priority === "low" && !pressing) return false;
  // Bills, renewals and statements are reminders about the email itself unless pressing.
  if (
    labelSlugs.has("money_contracts") &&
    triage.priority !== "high" &&
    !pressing &&
    !labelSlugs.has("opportunity") &&
    !labelSlugs.has("scheduling") &&
    !labelSlugs.has("issue_support")
  )
    return false;
  if (
    labelSlugs.has("opportunity") ||
    labelSlugs.has("scheduling") ||
    labelSlugs.has("money_contracts") ||
    labelSlugs.has("issue_support")
  ) {
    return true;
  }
  // A person writing to the owner (not a notice or list) may introduce someone new, so
  // their reply-or-action mail is screened for Relationship proposals even without a topic label.
  // The extraction prompt still proposes sparingly and only on literal evidence.
  if (sender && emailSenderKind({ ...sender, triage: { flags, queue: triage.queue } }) === "person") return true;
  return labelSlugs.has("operations");
}

export function deriveLegacyTriageLabel(input: {
  queue: EmailTriageQueue;
  disposition: EmailTriageDisposition;
  flags: EmailTriageFlag[];
  labelSlugs?: string[];
  labels?: EmailLabelSummary[];
}): EmailTriageLabel {
  if (input.disposition === "spam") return "spam";
  if (input.disposition === "trash") return "trash";
  if (input.disposition === "system_hidden") return "setup";
  if (input.queue === "needs_reply") return "needs_reply";
  if (input.queue === "waiting") return "waiting_on_them";
  if (input.queue === "fyi") return "fyi";
  if (input.flags.includes("risk")) return "risk";
  const slugs =
    input.labelSlugs ?? input.labels?.map((label) => label.slug) ?? [];
  if (slugs.includes("opportunity")) return "opportunity";
  if (slugs.includes("scheduling")) return "scheduling";
  if (slugs.includes("operations") || slugs.includes("money_contracts"))
    return "admin";
  return "fyi";
}

export function agentTriageFromFallbackClassification(
  classification: EmailTriageClassification,
  fallbackReason: string,
): AgentEmailTriageResult {
  return {
    relevance:
      classification.disposition === "spam"
        ? "abusive"
        : classification.queue === "fyi"
          ? "generic_bulk"
          : classification.queue === "review"
            ? "useful_work_context"
            : "actionable_work",
    action: classification.deterministic === "sign_in_link" ? "none" : actionFromQueue(classification.queue),
    confidence: 0.7,
    evidence: [fallbackReason, classification.reason].filter(Boolean),
    reason: classification.reason,
    summary: classification.summary,
    suggestedAction: classification.suggestedAction,
    queue: classification.queue,
    priority: classification.priority,
    disposition: classification.disposition,
    topicSlugs: classification.labelSlugs,
    customLabelSlugs: [],
    flags: classification.flags,
    dueAt: classification.dueAt ?? undefined,
  };
}

function actionFromQueue(
  queue: EmailTriageQueue,
): AgentEmailTriageResult["action"] {
  switch (queue) {
    case "needs_reply":
      return "reply";
    case "to_do":
      return "do";
    case "review":
      return "decide";
    case "waiting":
      return "wait";
    default:
      return "none";
  }
}

export function defaultSuggestedActionForQueue(
  queue: EmailTriageQueue,
  disposition: EmailTriageDisposition = "inbox",
) {
  if (disposition === "spam") return "Review only if this is not spam.";
  if (disposition === "trash")
    return "Return to Important if this needs attention.";
  if (disposition === "archived")
    return "Return to Important if action is needed.";
  if (disposition === "system_hidden") return "Finish email setup.";
  switch (queue) {
    case "needs_reply":
      return "Draft or send a reply.";
    case "to_do":
      return "Complete the requested action or turn it into a task.";
    case "review":
      return "Review when you have context.";
    case "waiting":
      return "Monitor or follow up if needed.";
    default:
      return "Archive when done.";
  }
}

function defaultPriorityForTriage(
  queue: EmailTriageQueue,
  flags: EmailTriageFlag[],
  labelSlugs: Set<string>,
) {
  if (
    flags.includes("risk") ||
    flags.includes("security") ||
    flags.includes("deadline") ||
    queue === "needs_reply"
  )
    return "high";
  if (
    queue === "to_do" ||
    queue === "review" ||
    queue === "waiting" ||
    labelSlugs.has("opportunity")
  )
    return "medium";
  return "low";
}

export function hasWorkRelevanceSignal(event: InboundEmailEvent) {
  return /\b(sponsor|sponsorship|collab|collaboration|partner|partnership|contract|booking|client|customer|student|course|brand|campaign|invoice|quote|rate|security|password|login|failed|failure|workflow|approval|deadline|employment|work(?:ing)? hours?|timesheets?|payroll|wages?|salary|payout|teaching assistant|\bta\b|research assistant|university|school|faculty|department)\b|(?:\u52e4\u52d9\u5165\u529b|\u52e4\u52d9|\u6388\u696dta|\u9ad8\u5ea6\u6388\u696dta|\u30ab\u30ea\u30ad\u30e5\u30e9\u30e0ta|\u81e8\u6642\u96c7\u7528|\u7d66\u4e0e|\u8cc3\u91d1|\u5831\u916c|\u627f\u8a8d|\u7533\u8acb|\u63d0\u51fa|\u5165\u529b|\u4e8b\u52d9\u6240)/i.test(
    meaningfulEmailText(event),
  );
}

function searchableEmailText(event: EmailRelevanceInput) {
  return `${event.from} ${event.subject} ${event.text} ${event.html ?? ""}`.toLowerCase();
}

function meaningfulEmailText(event: EmailRelevanceInput) {
  return [event.from, event.subject, meaningfulEmailBody(event)].join(" ").toLowerCase();
}

function meaningfulEmailBody(event: EmailRelevanceInput) {
  const body = event.text || (event.html ?? "").replace(/<blockquote[\s\S]*?<\/blockquote>/gi, " ");
  return cleanEmailTextForSemanticMatching(latestEmailText(body)).toLowerCase();
}

function cleanEmailTextForSemanticMatching(value: string) {
  return value
    .replace(/<style[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<script[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/\b(?:https?|mailto):\/\/\S+/gi, " ")
    .replace(/\b[a-z0-9+/_=-]{40,}\b/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#8202|#x200b);/gi, " ")
    .replace(/\s+/g, " ");
}

function hasExplicitRecipientTaskRequest(text: string) {
  return recipientWorkflowRequestPattern.test(text) || /(?:進めて|提出して|記入して|入力して|対応して|完了して|確認して)(?:ください|下さい)|(?:请|請)(?:继续|繼續|提交|填写|填寫|完成|处理|處理|确认|確認)|\b(?:action required|please (?:complete|review|submit|verify|upload|sign)|you (?:need|must|should) (?:complete|review|submit|verify|upload|sign)|your action is required|complete your|verify your|submit your)\b/.test(
    text,
  );
}

function hasRecipientScopedRiskSignal(text: string) {
  return /\b(?:your (?:account|payment|order|data|service)|account (?:is|has been)|payment (?:is|has been)|service (?:is|has been))\b[^.]{0,120}\b(?:risk|urgent|complaint|cancel|refund|overdue|problem|blocked)\b|\b(?:payment|account|service) (?:failed|problem|blocked|suspended|locked)\b/.test(
    text,
  );
}
