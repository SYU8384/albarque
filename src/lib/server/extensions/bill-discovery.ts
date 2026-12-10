import { billingDomain, knownCancellationPage, type CancellationPage } from "@/lib/extensions/bills";
import { matchText } from "@/lib/extensions/records";
import { updateLinkUrl } from "@/lib/updates-related-links";
import { fetchPublicPage } from "../local-web-fetch";
import { invokeProductWebTool } from "../product-web-tools";
import type { ExtensionContext } from "./runtime";
import type { StoredRecord } from "./store";

export function billDomain(bill: StoredRecord) {
  const supplied = billingDomain(bill.data.domain);
  if (supplied) return supplied;
  // A bank, app store or shared mail platform isn't the merchant's website.
  // Infer only a branded sender domain that exactly matches the billing name.
  const sender = billingDomain(bill.source?.senderDomain);
  const name = matchText(bill.data.biller);
  if (!sender || !name) return;
  const suffix = /(?:\.co\.(?:uk|jp)|\.(?:com|net|org|io|app|jp))$/.exec(sender)?.[0];
  const brand = suffix && sender.slice(0, -suffix.length).split(".").at(-1);
  if (brand && matchText(brand) === name && !["gmail", "outlook", "yahoo", "icloud", "hotmail", "live", "mail", "example"].includes(name)) {
    return `${brand}${suffix}`;
  }
}

/** Only public help articles. Never fetch an account action, token or email URL.
 * The same rule applies to every redirect and to destinations read from cache. */
export function officialHelp(value: unknown, domain: string) {
  const clean = updateLinkUrl(value);
  if (!clean || clean !== value) return false;
  const url = new URL(clean);
  if (url.protocol !== "https:" || url.search || url.hash || url.port) return false;
  if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) return false;
  if (/%|[a-f0-9]{24,}|\/(?:account|api|login|billing\/manage|actions?|checkout|confirm|cancel|graphql|redirect|unsubscribe)(?:\/|$)/i.test(url.pathname)) return false;
  return /^(help|support|docs)\./i.test(url.hostname) || /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:support|help|kb|docs|articles|faq)\//i.test(url.pathname);
}

const cancellationText = /(?:cancel(?:ling|lation)?|stop renewing|解約|退会|取消订阅|取消訂閱)/i;
const subscriptionText = /subscription|membership|renewal|billing|サブスクリプション|定期購入|订阅|訂閱/i;
export async function discoverHelp(domain: string, context: ExtensionContext, signal?: AbortSignal) {
  const key = `bill-help:${context.records.userId}:${domain}:${context.today}`;
  // Only the public billing domain goes out, never the user's description, receipt or account.
  const result = await invokeProductWebTool({
    agentId: `product-user:${context.records.userId}`, sessionKey: "expense-book:billing-help",
    tool: "web_search", args: { query: `site:${domain} how to cancel subscription`, count: 5 }, idempotencyKey: key, signal,
  }) as { results?: { url?: string; title?: string }[] } | null;
  for (const hit of (result?.results ?? []).slice(0, 5)) {
    if (!hit.url || !officialHelp(hit.url, domain) || !cancellationText.test(hit.title ?? "")) continue;
    const timeout = AbortSignal.timeout(8000);
    const page = await fetchPublicPage({ url: hit.url, maxChars: 8000, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, allow: url => officialHelp(url, domain) }).catch(() => undefined);
    if (signal?.aborted) break;
    if (!page) continue;
    if (page.status === 200 && officialHelp(page.url, domain) && cancellationText.test(page.text) && subscriptionText.test(page.text)) return page.url;
  }
}

export function cancellationFor(bill: StoredRecord, cached: Map<string, StoredRecord>, context: ExtensionContext): CancellationPage | undefined {
  const known = knownCancellationPage(bill.data.biller);
  if (known) return known;
  const domain = billDomain(bill);
  if (!domain) return;
  const url = cached.get(context.records.keyedId(`bill-help:${domain}`))?.data.url;
  if (typeof url === "string" && officialHelp(url, domain)) return { kind: "instructions", url, source: url };
}
