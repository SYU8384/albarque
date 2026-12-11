/**
 * Sender suggestions for extensions that read mail (Expense book): who in the user's mail looks
 * like a card, bank, shop or subscription. Only the sender and subject are read, here on this
 * computer, and no AI is involved. Nothing is added until the user ticks a sender.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { cleanSender, senderFor } from "@/lib/extensions/records";
import { MAIL_SENDER_LIMIT, redactNumbers } from "./mail-matcher";
import type { ExtensionContext } from "./runtime";
import { ExtensionError, getInstall, saveMailState } from "./store";

export type SenderKind = "card" | "bank" | "subscription" | "shop";
export type SenderSuggestion = { address: string; name: string; kind: SenderKind; count: number; subject: string; last: string };

/** How far back to look, and how much mail at most. */
export const SUGGEST_DAYS = 120;
const PAGE = 1000;
const PAGES = 8;
export const SUGGEST_LIMIT = 40;
const DISMISSED_LIMIT = 300;

/** Mail providers whose addresses are people, not companies. */
const PERSONAL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.jp", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "qq.com", "163.com", "126.com", "foxmail.com", "sina.com", "docomo.ne.jp", "ezweb.ne.jp", "softbank.ne.jp", "gmx.com", "gmx.de", "mail.com",
]);

/** Words that mark a transaction, by kind; the first kind with the most hits wins. */
const KINDS: [SenderKind, RegExp][] = [
  ["card", /\bcards?\b|credit|visa|master ?card|amex|american express|\bjcb\b|diners|statement|transaction|purchase alert|charged?\b|カード|クレジット|ご利用(?:のお知らせ|明細|代金|確認)?|利用明細|信用卡|刷卡|消费提醒|消費|账单|帳單/i],
  ["bank", /\bbank|banking|deposit|withdraw|wire|direct debit|balance|account (?:alert|activity)|paypay|suica|pasmo|revolut|\bwise\b|paypal|alipay|wechat ?pay|銀行|振込|振替|入金|出金|残高|口座|引き落とし|チャージ|银行|转账|入账|余额|支付宝|微信支付/i],
  ["subscription", /subscription|renew(?:al|s|ed)?\b|membership|your (?:plan|trial)|free trial|billing (?:update|reminder)|サブスク|定期(?:購入|便|購読)|会員|自動更新|订阅|续费|自动续|会员/i],
  ["shop", /receipt|your (?:bill|invoice)|bill is ready|請求|料金|账单金额|your order|order (?:confirm|#|no)|invoice|payment (?:received|confirm|successful)|thank you for your (?:purchase|order|payment)|領収書|ご注文|注文(?:確認|内容)|購入|お支払い|決済|発送|订单|收据|发票|付款|支付成功|購買/i],
];
/** Brands whose mail is mostly receipts and renewals. */
const SUBSCRIPTION_BRANDS = /netflix|spotify|apple\.com|itunes|google(?:play)?|youtube|adobe|disney|hulu|icloud|dropbox|openai|anthropic|github|notion|microsoft|nintendo|playstation|steam|audible|kindle|u-next|abema|dazn/i;
/** Marketing, which a sender that only sends offers shouldn't be suggested for. */
const PROMO = /\bsale\b|% off|\bdeals?\b|coupon|newsletter|webinar|news|セール|クーポン|キャンペーン|お得|メルマガ|优惠|促销|折扣/i;

type Row = { normalized_from_email: string | null; sender: string; subject: string; received_at: string };
type Tally = { address: string; name: string; count: number; hits: Record<SenderKind, number>; transactional: number; promo: number; subject: string; last: string; sampleAt: string; sampleTransactional: boolean };

/** The display name from a From header such as `"Visa Alerts" <alerts@example.com>`. */
export function displayName(from: string, address: string) {
  const match = /^\s*"?([^"<]*?)"?\s*</.exec(from);
  const name = match?.[1]?.trim();
  return name && name.toLowerCase() !== address ? name.slice(0, 60) : address.split("@")[1] ?? address;
}

/** Score each sender in a batch of mail; exported for tests. */
export function tallySenders(rows: Row[], skip: (address: string) => boolean) {
  const tallies = new Map<string, Tally>();
  for (const row of rows) {
    const address = cleanSender(row.normalized_from_email);
    if (!address || address.startsWith("@") || skip(address)) continue;
    const domain = address.split("@")[1] ?? "";
    if (PERSONAL_DOMAINS.has(domain)) continue;
    const tally = tallies.get(address) ?? { address, name: displayName(row.sender, address), count: 0, hits: { card: 0, bank: 0, subscription: 0, shop: 0 }, transactional: 0, promo: 0, subject: "", last: "", sampleAt: "", sampleTransactional: false };
    tally.count++;
    const subject = row.subject ?? "";
    const haystack = `${tally.name} ${address} ${subject}`;
    for (const [kind, pattern] of KINDS) if (pattern.test(haystack)) tally.hits[kind]++;
    if (SUBSCRIPTION_BRANDS.test(address)) tally.hits.subscription++;
    const transactional = KINDS.some(([, pattern]) => pattern.test(subject));
    if (transactional) tally.transactional++;
    else if (PROMO.test(subject)) tally.promo++;
    // The example subject is the newest transactional one, whatever came after it; an offer
    // only stands in while no transactional subject has been seen.
    const newer = row.received_at > tally.sampleAt;
    if (transactional ? !tally.sampleTransactional || newer : !tally.sampleTransactional && (newer || !tally.subject)) {
      tally.subject = redactNumbers(subject).slice(0, 120);
      tally.sampleAt = row.received_at;
      tally.sampleTransactional = transactional;
    }
    if (row.received_at > tally.last) tally.last = row.received_at;
    tallies.set(address, tally);
  }
  return tallies;
}

/** Senders worth suggesting, most useful first. */
export function rankSuggestions(tallies: Map<string, Tally>, limit = SUGGEST_LIMIT): SenderSuggestion[] {
  return [...tallies.values()]
    // At least one transactional subject, and mostly not offers.
    .filter((t) => t.transactional > 0 && t.transactional >= t.promo / 2 && Object.values(t.hits).some((n) => n > 0))
    .map((t) => {
      const kind = (Object.entries(t.hits) as [SenderKind, number][]).sort((a, b) => b[1] - a[1])[0][0];
      return { address: t.address, name: t.name, kind, count: t.count, subject: t.subject, last: t.last.slice(0, 10), score: t.transactional * 2 + t.count };
    })
    .sort((a, b) => b.score - a.score || b.last.localeCompare(a.last))
    .slice(0, limit)
    .map(({ score: _score, ...s }) => { void _score; return s; });
}

async function listedSenders(context: ExtensionContext) {
  const mail = context.manifest.mail!;
  const rows = await context.records.list(mail.senders.collection, { limit: 200 });
  return rows.map((r) => cleanSender(r.data[mail.senders.field])).filter((s): s is string => Boolean(s));
}

/** Suggestions from the last SUGGEST_DAYS days of mail, leaving out senders already listed or dismissed. */
export async function suggestSenders(context: ExtensionContext, options: { db?: SupabaseClient; now?: Date } = {}) {
  if (!context.manifest.mail) throw new ExtensionError("not_found");
  const db = options.db ?? createSupabaseAdmin();
  const listed = await listedSenders(context);
  const dismissed = new Set(context.install.settings.mail?.dismissedSenders ?? []);
  const skip = (address: string) => dismissed.has(address) || Boolean(senderFor(address, listed));
  const since = new Date((options.now ?? new Date()).getTime() - SUGGEST_DAYS * 864e5).toISOString();
  const rows: Row[] = [];
  for (let page = 0; page < PAGES; page++) {
    // Ordered by time and id so messages sharing a timestamp at a page edge aren't skipped.
    const { data, error } = await db.from("email_messages").select("normalized_from_email,sender,subject,received_at").eq("user_id", context.records.userId)
      .eq("direction", "incoming").gte("received_at", since)
      .order("received_at", { ascending: false }).order("id", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new ExtensionError("unavailable");
    const batch = (data ?? []) as Row[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return { days: SUGGEST_DAYS, listed: listed.length, room: Math.max(0, MAIL_SENDER_LIMIT - listed.length), suggestions: rankSuggestions(tallySenders(rows, skip)) };
}

// Sender changes for one install run one at a time (the app runs one server), so two windows can't
// both pass the limit check or overwrite each other's dismissals.
const queues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(context: ExtensionContext, work: () => Promise<T>): Promise<T> {
  const key = `${context.records.userId}:${context.manifest.id}`;
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  queues.set(key, run);
  void run.finally(() => { if (queues.get(key) === run) queues.delete(key); }).catch(() => undefined);
  return run;
}

/** Add the senders the user ticked, up to the sender limit. Returns how many were added. */
export async function addSuggestedSenders(context: ExtensionContext, picked: { address: string; label?: string }[]) {
  const mail = context.manifest.mail;
  if (!mail || !Array.isArray(picked)) throw new ExtensionError("invalid");
  return oneAtATime(context, () => addSenders(context, mail, picked));
}

async function addSenders(context: ExtensionContext, mail: NonNullable<ExtensionContext["manifest"]["mail"]>, picked: { address: string; label?: string }[]) {
  const listed = await listedSenders(context);
  // Check the whole selection fits before adding any, so a failure never leaves part of it on.
  const fresh = new Map<string, string>();
  for (const p of picked.slice(0, MAIL_SENDER_LIMIT)) {
    const address = cleanSender(p?.address);
    if (!address || listed.includes(address) || fresh.has(address)) continue;
    fresh.set(address, typeof p.label === "string" ? p.label.trim().slice(0, 60) : "");
  }
  if (listed.length + fresh.size > MAIL_SENDER_LIMIT) throw new ExtensionError("limit");
  let added = 0;
  for (const [address, label] of fresh) {
    await context.records.insert(mail.senders.collection, { [mail.senders.field]: address, ...(label ? { label } : {}) }, { key: `sender:${address}` });
    listed.push(address);
    added++;
  }
  return { added };
}

/** Stop suggesting these senders. */
export async function dismissSenders(context: ExtensionContext, addresses: unknown[]) {
  const clean = addresses.map(cleanSender).filter((s): s is string => Boolean(s));
  return oneAtATime(context, async () => {
    // Merged with the saved list as it is now, not as it was when this request started.
    const current = await getInstall(context.records.userId, context.manifest.id, context.records.db);
    const kept = [...new Set([...(current?.settings.mail?.dismissedSenders ?? []), ...clean])].slice(-DISMISSED_LIMIT);
    await saveMailState(context.records.userId, context.manifest.id, { dismissedSenders: kept }, context.records.db);
    return { dismissed: clean.length };
  });
}
