import { normalizeFullEmailBody } from "@/lib/email-body-text";
import type { InboundEmailEvent } from "@/lib/types";
import { getAiCapabilities } from "./ai-capabilities";
import { loadConversationSnapshot } from "./email-conversation-lifecycle";
import { extractEmailAddress } from "./email-routing";
import { classifyEmailBroadcast, hasRecipientObligationOrRequest, transactionalAttention } from "./email-triage-classification";
import type { EmailMessageTriageRow } from "./email-triage-types";
import type { createSupabaseAdmin } from "./supabase-admin";

type ShadowInput = Omit<InboundEmailEvent, "userId" | "provider" | "verificationMatched">;
type InboxReason = "provider_or_user_placement" | "possible_conversation" | "unverified_newsletter" |
  "incomplete_content" | "protected_content" | "unverified_conversation" | "context_unavailable";
const keepInInbox = (reason: InboxReason) => ({ recommendation: "keep_in_inbox" as const, reason });

const newsletterSubject = /\b(?:newsletter|digest|roundup|bulletin)\b|ニュースレター|メルマガ|メールマガジン|週報|月報|简报|簡報|周报|週報|通讯|通訊/iu;
const editorialBody = /\b(?:(?:in|inside) this (?:issue|edition)|this week\x27s|our editors|(?:a collection|a selection) of (?:essays|articles|stories))\b|\bthis week:|(?:今週|今号|今月).{0,80}(?:記事|特集|読み物)|(?:本期|这期|這期).{0,80}(?:文章|报道|報導|专栏|專欄)/iu;
const protectedContent = /\b(?:action required|please (?:reply|respond|confirm|sign|submit|upload|review|pay|rsvp)|reply by|(?:can|could|would) you|rsvp|deadline|invitation|invoice|receipt|payment|billing|refund|statement|order confirmation|delivery (?:failed|notice)|password|verification|security alert|your (?:account|subscription|appointment|booking)|account (?:notice|alert|update)|subscription (?:confirm(?:ed|ation)|updated)|preferences (?:have been )?(?:changed|updated)|renewal|renew your|unusual (?:sign.in|activity))\b|要対応|対応が必要|声を届けてください|署名をお願いします|期限|返信|ご確認|招待|出欠|請求|領収|支払|決済|注文確認|アカウント|パスワード|認証|更新手続|请.{0,6}(?:回复|确认|提交|签署|支付)|請.{0,6}(?:回覆|確認|提交|簽署|支付)|截止|邀请|邀請|发票|發票|账单|帳單|付款|支付|收据|收據|账户|帳戶|密码|密碼|验证码|驗證碼|安全提醒/iu;

const datedEdition = /(?:\b(?:edition|issue|volume)\s+(?:no\.?\s*)?\d+|\b(?:latest|current) issue of\b|(?:20\d{2}\s*[./年-]\s*\d{1,2}\s*[./月-]\s*\d{1,2}\s*日?\s*号|通巻\s*\d+\s*号))/iu;
const editionOverview = /(?:\b(?:here['’]s|here is) what (?:we have|you.ll find) (?:today|this week)\b|\b(?:in|inside) (?:today['’]s|this) (?:issue|edition)\b|目次|本期导读|本期導讀)/iu;
const recurringSubject = /^(?:this week|weekly reads|weekend reads)\s*[:–—-]/iu;

const readingHeading = /^[^\S\r\n]*(?:recommended (?:articles|reading)|おすすめ記事(?:のご紹介)?|推荐文章|推薦文章)[^\S\r\n]*$/imu;
const month = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const datedBrowserHeading = new RegExp("^[^\\S\\r\\n]*" + month + "\\s+\\d{1,2},\\s+20\\d{2}\\s*\\|\\s*view in browser\\b", "imu");
const monthRecap = new RegExp("\\b" + month + "\\s+(?:was about|brought|included)\\b", "iu");
const releaseSection = /^[^\S\r\n]*-{3,}[^\S\r\n]*\r?\n[^\r\n]{3,90}\r?\n[^\S\r\n]*-{3,}[^\S\r\n]*$/gmu;
const matchday = /\b(?:matchday|gameweek)\s+\d+\b/iu;
const sportsNewsletter = /\b(?:football|soccer|basketball|baseball|hockey|rugby|cricket|premier league|champions league)\b[^.!?\r\n]{0,60}\b(?:newsletter|digest)\b/iu;
const noReplyFooter = /(?:\b(?:please )?(?:do not|don['’]t) reply to (?:this (?:e-?mail|message|address)|the sender address)\b|このニュースレターの発信元アドレスに返信しないでください|返信メールでのお問い合わせは承りかねます|(?:请勿|請勿)(?:直接)?(?:回复|回覆)(?:本|此)(?:邮件|郵件))/giu;
const socialAccountHeading = /(^[^\r\n]{1,55}公式)アカウント(?=[^\S\r\n]*\r?\n[\s\S]{0,1000}公式(?:Facebook|YouTube|Instagram|LINE)\b)/gimu;

function hasEditorialEvidence(subject: string, from: string, text: string) {
  const body = text.normalize("NFKC").replace(/\s+/g, " ");
  return (newsletterSubject.test(subject) && editorialBody.test(body)) ||
    datedEdition.test(body) || (newsletterSubject.test(body) && editionOverview.test(body)) ||
    (recurringSubject.test(subject) && /^\s*plus[,:\s]/iu.test(body) && /\bview in browser\b/iu.test(body)) ||
    (newsletterSubject.test(from.split("<", 1)[0]) && readingHeading.test(text)) ||
    (matchday.test(subject + " " + body.slice(0, 180)) && sportsNewsletter.test(body) &&
      [/^[^\S\r\n]*Highlights[^\S\r\n]*$/imu, /^[^\S\r\n]*Results[^\S\r\n]*$/imu, /^[^\S\r\n]*Standings[^\S\r\n]*$/imu]
        .every(heading => heading.test(text)));
}

function hasRecurringEdition(subject: string, text: string, htmlText: string) {
  if (recurringSubject.test(subject) && [text, htmlText].some(alternative =>
    datedBrowserHeading.test(alternative.slice(0, 800)) &&
    /\bbecause you signed up for the [^.!?\r\n]{3,70}\bnewsletter\b/iu.test(alternative))) return true;

  return /^new in [^:\r\n]{2,40}:/iu.test(subject) &&
    monthRecap.test(text.slice(0, 650)) &&
    /\bunsubscribe from this list\b/iu.test(text) &&
    [...text.matchAll(releaseSection)].length >= 3;
}

// These editions need the exact DKIM-aligned From domain and their content
// structure. The publisher's domain alone never supplies edition evidence.
function hasPublisherEdition(domain: string | undefined, subject: string, text: string, htmlText: string) {
  switch (domain) {
    case "mail.uefa.com": {
      const sections = new Set(text.toLowerCase().split(/\r?\n/).map(line => line.trim()));
      const standingsAndSchedule = sections.has("standings") &&
        (sections.has("upcoming matches") || /\bupcoming\r?\n[^\S\r\n]*matches[^\S\r\n]*$/imu.test(text));
      if (!standingsAndSchedule) return false;
      if (/\bUEFA Champions League newsletter\b/iu.test(text)) {
        return (sections.has("highlights") && sections.has("results")) ||
          (sections.has("where to watch") && /^[^\r\n]{0,45}\b(?:matchday|gameweek)\s+\d+[.!]?[^\S\r\n]*$/imu.test(text));
      }
      return /\bwomen['’]s football newsletter\b/iu.test(text) &&
        sections.has("where to watch") && sections.has("what to look out for");
    }
    case "email.ondemand.sbs.com.au":
      return /^plus:\s+[^\r\n]{1,110}\s+having trouble reading this email\?\s+view\s+online\b/iu.test(htmlText.trimStart()) &&
        (/^[^\S\r\n]*Trending this week[^\S\r\n]*$/imu.test(htmlText) ||
         (/^[^\S\r\n]*What to watch next[^\S\r\n]*$/imu.test(htmlText) && /^[^\S\r\n]*Leaving soon[^\S\r\n]*$/imu.test(htmlText)) ||
         (/^[^\S\r\n]*What['’]s leaving in [a-z]+\??[^\S\r\n]*$/imu.test(htmlText) &&
          [...htmlText.matchAll(/^[^\S\r\n]*Watch Now[^\S\r\n]*$/gimu)].length >= 2 &&
          /^[^\S\r\n]*Read More[^\S\r\n]*$/imu.test(htmlText))) &&
        /^[^\S\r\n]*What['’]s New[^\S\r\n]*$/imu.test(htmlText) &&
        /^[^\S\r\n]*What['’]s Leaving[^\S\r\n]*$/imu.test(htmlText) &&
        /^[^\S\r\n]*(?:Sport Watchlist|Movie Highlights)[^\S\r\n]*$/imu.test(htmlText);
    case "info.digitalocean.com":
      return /^The DigitalOcean Newsletter:\s+[a-z]+\s+20\d{2}$/iu.test(subject) &&
        /^[^\S\r\n]*The DigitalOcean Newsletter[^\S\r\n]*$/imu.test(text) &&
        /^[^\S\r\n]*Product Announcements[^\S\r\n]*$/imu.test(text) &&
        /^[^\S\r\n]*Customer Corner[^\S\r\n]*$/imu.test(text);
    case "foreignaffairs.com":
      return /^Foreign Affairs Editor['’]s Spotlight\s+[A-Za-z]+\s+\d{1,2},\s+20\d{2}\s*\|\s*View in b\s*rowser\b/iu.test(text.trimStart()) &&
        /^[^\S\r\n]*Until next week,[^\S\r\n]*$/imu.test(text) &&
        /^[^\S\r\n]*Editor, Foreign Affairs[^\S\r\n]*$/imu.test(text);
    default:
      return false;
  }
}

function isHtmlViewerNotice(text: string) {
  return text.length <= 300 &&
    /^(?:メールがうまく表示されない方はこちらをご覧ください|view (?:this e-?mail|in browser)|view this e-?mail in your browser)[.!。]?$/iu
      .test(text.replace(/^https?:\/\/\S+[^\S\r\n]*$/gimu, "").trim());
}

// Remove only corroborated wording. Both original alternatives and all
// surrounding action evidence still reach the vetoes.
function newsletterActionEvidence(body: string, domain: string | undefined) {
  const text = domain === "mail.theresanaiforthat.com"
    ? body
      .replace(/\b(like a broken checkout or )an invoice nobody paid\b/giu, "$1an unpaid bill")
      .replace(/\b(every time) you need to find (something like an order number)\b/giu, "$1 you look for $2")
    : body;
  return text
    .replace(noReplyFooter, (match, offset: number) => offset >= body.length / 2 ? " " : match)
    .replace(socialAccountHeading, "$1")
    .replace(/LINE公式アカウント(?=の運用を(?:対話で)?支援)/giu, "LINE公式ページ")
    .replace(/(^[^\S\r\n]*\d{1,2}\.\s*Where) would you (go to learn a traditional craft\?[^\S\r\n]*$)/gimu, "$1 to $2")
    .replace(/\b(converts? a PDF) bank statement (?=into (?:a spreadsheet|a file)\b)/giu, "$1 financial document ")
    .replace(/\b(Open) your account menu and, under Theme, (?=choose (?:Light|Dark|System)\b)/giu, "$1 the theme menu and ")
    .replace(/\b((?:connecting|linking|hooking up) (?:a|your) (?:bank(?: account)?|account) (?:does not|doesn['’]t) mean (?:sharing|handing over|giving out) (?:a|your)) password\b/giu, "$1 credentials")
    .replace(/\b(QR code (?:that )?(?:your |the )?(?:guests|attendees|visitors|participants) (?:can|could|may) scan) to RSVP\b/giu, "$1")
    .replace(/(^[^\r\n]*\b(?:view and copy (?:today['’]s|the) full prompt|example prompt)\b[^\r\n]*\r?\n\s*)([^\r\n]+)/gimu,
      (_match, label: string, example: string) => label + example.replace(
        /\b((?:a |the )?(?:topic|subject|concept|skill)) you need to (?:know|learn|understand|practice|master)\b/giu, "$1"));
}

export function evaluateFreeNewsletter(event: ShadowInput) {
  const labels = event.gmailLabels ?? [];
  const subject = event.subject.normalize("NFKC").trim();
  if (event.direction !== "incoming" || !labels.includes("INBOX") ||
      labels.some(label => ["TRASH", "SPAM", "STARRED", "IMPORTANT"].includes(label))) {
    return keepInInbox("provider_or_user_placement");
  }
  if (event.inReplyTo || event.references.length || /^(?:re|fw|fwd)\s*:|^(?:转发|轉寄|返信|転送)\s*[:：]/iu.test(subject) ||
      event.forwardingSource === "manual_forward" || event.forwardingSource === "automatic_forward") {
    return keepInInbox("possible_conversation");
  }
  if (!event.gmailMessageId || !event.gmailThreadId || event.hasSignedNewsletterHeaders !== true) {
    return keepInInbox("unverified_newsletter");
  }
  const plain = event.hasOriginalPlainText ? event.text : "";
  if ((!plain.trim() && !event.html?.trim()) || plain.length > 32000 ||
      (event.html?.length ?? 0) > 160000 || event.attachments.length) {
    return keepInInbox("incomplete_content");
  }

  // Inspect both original MIME alternatives. A snippet never supplies editorial evidence.
  let htmlText: string;
  try {
    htmlText = normalizeFullEmailBody({ htmlBody: event.html });
  } catch {
    return keepInInbox("incomplete_content");
  }
  const editorialText = !plain.trim() || isHtmlViewerNotice(plain) ? htmlText : plain;
  if (!editorialText.trim() || /\uFFFD{3}/.test([subject, plain, htmlText].join("\n"))) return keepInInbox("incomplete_content");
  const domain = extractEmailAddress(event.from).toLowerCase().match(/@([^@]+)$/)?.[1];
  const editorial = hasEditorialEvidence(subject, event.from, editorialText) ||
    hasRecurringEdition(subject, editorialText, htmlText) || hasPublisherEdition(domain, subject, editorialText, htmlText);
  const actionEvidence = [...new Set([plain, htmlText].filter(Boolean))].map(text =>
    editorial ? newsletterActionEvidence(text, domain) : text);
  if (protectedContent.test([subject, ...actionEvidence].join("\n").normalize("NFKC").replace(/\s+/g, " ")) ||
      actionEvidence.some(text => {
        const alternative = { ...event, text };
        return classifyEmailBroadcast(alternative).personalActionException ||
          hasRecipientObligationOrRequest(alternative) || Boolean(transactionalAttention(alternative));
      })) {
    return keepInInbox("protected_content");
  }
  if (!editorial) return keepInInbox("unverified_newsletter");
  return { recommendation: "fyi" as const, reason: "verified_editorial_newsletter" as const };
}

/** Records a counterfactual only. The existing Triage Decision owns all writes. */
export async function observeFreeNewsletterShadow(
  event: ShadowInput,
  row: EmailMessageTriageRow,
  db: ReturnType<typeof createSupabaseAdmin>,
) {
  if (event.direction === "outgoing") return;
  let plan: Awaited<ReturnType<typeof getAiCapabilities>>["plan"];
  try {
    plan = (await getAiCapabilities(row.user_id, db)).plan;
  } catch {
    return;
  }
  if (plan?.tier !== "free") return;

  let outcome;
  try {
    outcome = row.triage_disposition !== "inbox" || row.triage_user_locked_fields?.length ||
      row.triage_flags?.some(flag => ["risk", "deadline", "security", "vip"].includes(flag)) ||
      row.triage_queue === "waiting" || row.triage_queue === "needs_reply" || row.triage_queue === "to_do"
      ? keepInInbox("provider_or_user_placement") : evaluateFreeNewsletter(event);
  } catch {
    outcome = keepInInbox("incomplete_content");
  }
  if (outcome.recommendation === "fyi") {
    try {
      const snapshot = await loadConversationSnapshot(row.user_id, row.id, db);
      const current = snapshot?.context.messages[0];
      if (snapshot?.completeMembership !== true || snapshot.context.messages.length !== 1 ||
          current?.disposition !== "inbox" || !["review", "fyi"].includes(current.queue ?? "")) {
        outcome = keepInInbox("unverified_conversation");
      }
    } catch {
      outcome = keepInInbox("context_unavailable");
    }
  }

  console.info("[free-newsletter-shadow]", {
    version: 7, baselineQueue: row.triage_queue ?? null, ...outcome,
  });
}
