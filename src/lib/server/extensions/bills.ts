import { billCollection, billDeadline, EXPENSE_BOOK, knownCancellationPage, missedDate, nextBillDate, type BillOverview, type BillRow } from "@/lib/extensions/bills";
import type { ExtensionTool } from "@/lib/extensions/manifest";
import { addDays, matchText, type RecordData } from "@/lib/extensions/records";
import type { ExtensionContext } from "./runtime";
import { ExtensionError, type StoredRecord } from "./store";
import { billDomain, cancellationFor, discoverHelp } from "./bill-discovery";

export type Preference = "mail" | "online" | "desktop";
const preferenceKey = (c: ExtensionContext, key: Preference) => `bill-pref:${c.install.installedAt}:${key}`;
export async function billPreference(c: ExtensionContext, key: Preference) {
  const record = await c.records.get("bill_preferences", c.records.keyedId(preferenceKey(c, key)));
  return record?.data[key === "mail" ? "mail_since" : key];
}
export async function setBillPreference(c: ExtensionContext, key: Preference, enabled: boolean) {
  if (c.manifest.id !== EXPENSE_BOOK) throw new ExtensionError("invalid");
  const data = key === "mail" ? { mail_since: enabled ? new Date().toISOString() : null } : { [key]: enabled };
  await c.records.insert("bill_preferences", data, { key: preferenceKey(c, key) });
}

/** Any bill for this service, whatever its status, so a dismissed one isn't suggested again. */
function knownBill(bills: StoredRecord[], service: unknown, biller: unknown) {
  const name = matchText(service);
  return bills.some(r => matchText(r.data.service) === name && (!biller || !r.data.biller || matchText(r.data.biller) === matchText(biller)));
}

const billIdentity = (service: unknown, biller: unknown) => `bill:${matchText(service)}:${matchText(biller)}`;
export async function suggestBill(c: ExtensionContext, data: RecordData, evidence: Record<string, unknown>, existing?: StoredRecord[]) {
  const service = matchText(data.service);
  if (!service) return;
  if (knownBill(existing ?? await c.records.list("bills"), data.service, data.biller)) return;
  return c.records.insertOnce("bills", { ...data, status: "review" }, billIdentity(data.service, data.biller), evidence);
}

type Candidate = { data: RecordData; evidence: Record<string, unknown> };

// Three consecutive months, once a month at roughly the same day and price.
// Three visits to a shop within one month do not qualify. `expenses` is newest first.
export function repeatingCandidates(expenses: StoredRecord[], bills: StoredRecord[], currency: string): Candidate[] {
  const groups = new Map<string, StoredRecord[]>();
  for (const r of expenses) {
    const merchant = matchText(r.data.merchant);
    // Income and moves between the user's own accounts (top-ups, card payments) are never bills.
    if (!merchant || !(Number(typeof r.data.paid === "number" ? r.data.paid : r.data.amount) > 0) || r.data.bill_id || r.data.kind === "income" || r.data.kind === "transfer") continue;
    const group = groups.get(merchant) ?? [];
    group.push(r);
    groups.set(merchant, group);
  }
  const found: Candidate[] = [];
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    const last = group.slice(0, 3);
    const [a, b, d] = last.map(r => String(r.data.date));
    const gap = (end: string, start: string) => (Date.parse(end) - Date.parse(start)) / 86400000;
    if ([gap(a, b), gap(b, d)].some(days => days < 26 || days > 35)) continue;
    // A split payment repeats as what was paid in total, not the user's share.
    const charged = (r: StoredRecord) => Number(typeof r.data.paid === "number" ? r.data.paid : r.data.amount);
    const [amount, ...rest] = last.map(charged);
    if (rest.some(value => Math.abs(value - amount) > amount * .15)) continue;
    const merchant = last[0].data.merchant;
    if (knownBill(bills, merchant, null)) continue;
    // A charge on a short month's last day (Feb 28) stands for a later day (31st). The anchor is the
    // next payment unless that falls in a short month and would move every later payment earlier;
    // then it is the past charge with the latest day, and the schedule clamps it in short months.
    const latestDay = last.map(r => String(r.data.date)).reduce((best, date) => date.slice(8) > best.slice(8) ? date : best, a);
    const next = nextBillDate(latestDay, "monthly", addDays(a, 1));
    const anchor = next && next.slice(8) === latestDay.slice(8) ? next : latestDay;
    // A statement merchant doesn't establish who manages a subscription.
    found.push({ data: { service: merchant, amount, currency: currency || null, anchor, cycle: "monthly", estimated: true },
      evidence: { kind: "pattern", quote: last.map(r => `${r.data.date}: ${charged(r)}`).join(" · ") } });
  }
  return found;
}

/** Saves repeating charges as suggestions. Only on an explicit request ("Find repeating charges"). */
export async function suggestRepeating(c: ExtensionContext, expenses: StoredRecord[], bills: StoredRecord[], currency: string) {
  let created = 0;
  for (const { data, evidence } of repeatingCandidates(expenses, bills, currency)) {
    if (await suggestBill(c, data, evidence, bills)) created++;
  }
  return created;
}

function paymentPeriod(bill: RecordData, expense: StoredRecord) {
  const day = String(expense.data.date);
  const due = nextBillDate(bill.anchor, bill.cycle, addDays(day, -3));
  return due && due <= addDays(day, 3) ? due : null;
}

function matchesMerchant(bill: RecordData, merchant: unknown) {
  const name = matchText(merchant);
  if (!name) return false;
  if (name === matchText(bill.service)) return true;
  const provider = matchText(bill.biller);
  // App-store and processor charges don't identify which service was paid for.
  return provider === name && !["apple", "appstore", "appleappstore", "applecombill", "googleplay", "paypal", "stripe", "paddle"].includes(provider);
}

export async function billOverview(c: ExtensionContext, findPatterns = false): Promise<BillOverview> {
  const [initial, expenses, settings, mail, desktop, online, activity] = await Promise.all([
    c.records.list("bills"), c.records.list("expenses", { from: addDays(c.today, -370), to: c.today }), c.records.single("settings"),
    billPreference(c, "mail"), billPreference(c, "desktop"), billPreference(c, "online"), c.records.list("bill_activity"),
  ]);
  // The settings form stores what was typed, such as "eur"; bills use ISO codes.
  const currency = String(settings?.data.currency || "").trim().toUpperCase();
  const added = findPatterns ? await suggestRepeating(c, expenses, initial, currency) : 0;
  const bills = (added ? await c.records.list("bills") : initial).filter(r => r.data.status !== "dismissed");
  const tracked = bills.filter(r => r.data.status === "active");
  const links = new Map<string, { date: string; amount: number; period: string }>();
  const charges: BillOverview["charges"] = [];
  for (const exp of expenses) {
    const { merchant, date, bill_id: explicit, kind, paid } = exp.data;
    // Income and transfers never pay a bill; a split payment matches on what was paid in total.
    if (kind === "income" || kind === "transfer") continue;
    const amount = typeof paid === "number" ? paid : exp.data.amount;
    if (typeof amount !== "number" || amount <= 0 || typeof date !== "string") continue;
    const matches = explicit ? tracked.filter(b => b.id === explicit) : tracked.filter(b =>
      matchesMerchant(b.data, merchant) &&
      (!currency || !b.data.currency || b.data.currency === currency) &&
      (b.data.estimated || !b.data.amount || amount === b.data.amount) && paymentPeriod(b.data, exp));
    const bill = matches.length === 1 ? matches[0] : null;
    if (bill && !links.has(bill.id)) links.set(bill.id, { date, amount, period: paymentPeriod(bill.data, exp) ?? date });
    charges.push({ id: exp.id, title: String(merchant), amount, date, billId: bill?.id ?? (explicit ? String(explicit) : null) });
  }
  const cache = new Map(activity.map(r => [r.id, r]));
  const rows: BillRow[] = bills.map(b => {
    const lastPayment = links.get(b.id);
    const after = lastPayment ? addDays(lastPayment.period, 1) : "";
    const due = nextBillDate(b.data.anchor, b.data.cycle, after > c.today ? after : c.today);
    return { id: b.id, data: b.data, due, lastPayment, cancellation: cancellationFor(b, cache, c),
      evidence: typeof b.source?.quote === "string" ? b.source.quote : undefined,
      messageId: typeof b.source?.messageId === "string" ? b.source.messageId : undefined,
      missed: missedDate(b.data, lastPayment, c.today) };
  }).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  return { today: c.today, currency, rows, charges: charges.slice(0, 150), preferences: { mail: Boolean(mail), online: !!online, desktop: !!desktop } };
}

/** A claim older than this that was never marked sent was lost (the app quit mid-send) and is retried. */
export const REMINDER_RETRY_MS = 10 * 60_000;
const REMINDER_ATTEMPTS = 3;

/**
 * Claims one reminder for this tick. Each attempt is a first-writer-wins record, so two
 * ticks never both send; an attempt that was never marked sent may be taken over by the
 * next attempt once it is stale. Returns false when it was sent, is being sent, or ran out of attempts.
 */
export async function claimReminder(c: ExtensionContext, key: string, now = Date.now()) {
  // A claim under the bare key comes from before claims were marked sent; its alert went out.
  if (await c.records.get("bill_activity", c.records.keyedId(key))) return false;
  if (await c.records.get("bill_activity", c.records.keyedId(`${key}:sent`))) return false;
  for (let attempt = 0; attempt < REMINDER_ATTEMPTS; attempt++) {
    const attemptKey = `${key}:attempt${attempt}`;
    const claim = await c.records.get("bill_activity", c.records.keyedId(attemptKey));
    if (!claim) return Boolean(await c.records.insertOnce("bill_activity", { date: c.today }, attemptKey));
    if (now - Date.parse(claim.createdAt) < REMINDER_RETRY_MS) return false;
  }
  return false;
}

/** Runs on the desktop's existing extension tick even when there is no new
 * mail. Skip expired alerts on wake; the bill still shows its deadline. */
export async function maintainBills(c: ExtensionContext, signal?: AbortSignal) {
  const [mail, desktop, online] = await Promise.all([billPreference(c, "mail"), billPreference(c, "desktop"), billPreference(c, "online")]);
  if (!mail && !desktop && !online) return;
  // Suggestions from stored charges are made only when the user asks (Find repeating charges).
  const view = await billOverview(c);
  const notify = desktop ? (await import("../updates-notifications")).desktopNotifier() : undefined;
  if (notify) {
    const fresh: { row: BillRow; deadline: NonNullable<ReturnType<typeof billDeadline>>; key: string }[] = [];
    if (signal?.aborted) return;
    // A claim is saved before its alert goes out, so concurrent ticks alert once. Once a
    // claim is saved, nothing may stop the alert: stop claiming instead, and still notify.
    // If the app is killed in between, the claim is never marked sent and a later tick retries.
    for (const row of view.rows) {
      if (signal?.aborted) break;
      if (row.data.status !== "active" || typeof row.data.remind_days !== "number") continue;
      const deadline = billDeadline(row.data, row.due, c.today);
      if (!deadline || deadline.date < c.today || addDays(deadline.date, -row.data.remind_days) > c.today) continue;
      const key = `bill-reminder:${row.id}:${deadline.kind}:${deadline.date}`;
      try {
        if (await claimReminder(c, key)) fresh.push({ row, deadline, key });
      } catch (error) {
        if (!fresh.length) throw error;
        break;
      }
    }
    if (fresh.length) {
      const { localizedCopy, resolveLocale, isLocalePreference } = await import("@/lib/preferences");
      const { data } = await c.records.db.from("workspace_settings").select("locale_preference").eq("user_id", c.records.userId).maybeSingle()
        .then((result) => result, () => ({ data: null }));
      const locale = resolveLocale(isLocalePreference(data?.locale_preference) ? data.locale_preference : "auto");
      const { row, deadline } = fresh[0];
      const label = deadline.kind === "cancel" ? localizedCopy(locale, "Cancel by", "取消截止", "解約期限") : deadline.kind === "trial"
        ? localizedCopy(locale, "Trial ends", "试用结束", "試用終了") : localizedCopy(locale, "Payment due", "付款日", "支払日");
      const body = fresh.length > 1 ? localizedCopy(locale, `${fresh.length} upcoming bill deadlines`, `${fresh.length} 个账单即将到期`, `${fresh.length} 件の支払期限`) :
        `${row.data.service} · ${label} ${deadline.date}`;
      notify({ title: localizedCopy(locale, "Recurring bills", "固定账单", "定期支払い"), body,
        url: `/extensions/expenses?view=bills${fresh.length === 1 ? `&bill=${encodeURIComponent(row.id)}` : ""}` });
      for (const claim of fresh) await c.records.insertOnce("bill_activity", { date: c.today }, `${claim.key}:sent`).catch(() => undefined);
    }
  }
  if (!online) return;
  const bills = await c.records.list("bills");
  for (const bill of bills) {
    if (signal?.aborted) return;
    if (!["active", "review"].includes(String(bill.data.status)) || knownCancellationPage(bill.data.biller)) continue;
    const domain = billDomain(bill);
    if (!domain) continue;
    const key = `bill-help:${domain}`;
    const cached = await c.records.get("bill_activity", c.records.keyedId(key));
    if (cached && String(cached.data.date) > addDays(c.today, cached.data.url ? -30 : -1)) continue;
    if (!await billPreference(c, "online")) return;
    let url: string | undefined;
    try { url = await discoverHelp(domain, c, signal); } catch { if (signal?.aborted) return; }
    await c.records.insert("bill_activity", { date: c.today, url: url ?? null }, { key });
    break; // Bound public lookups per tick.
  }
}

/** Alba's list_bills tool. Read-only: repeating charges come back as candidates and are never saved here. */
export async function billsQuery(c: ExtensionContext) {
  const overview = await billOverview(c);
  const [bills, expenses] = await Promise.all([c.records.list("bills"), c.records.list("expenses", { from: addDays(c.today, -370), to: c.today })]);
  const candidates = repeatingCandidates(expenses, bills, overview.currency).map(({ data, evidence }) => ({ ...data, evidence: evidence.quote }));
  return { today: overview.today, currency: overview.currency, bills: overview.rows, candidates, href: "/extensions/expenses?view=bills" };
}

/** Fields the mail model fills for a bill; each item also carries a verbatim quote. */
export const billMailFields = billCollection.fields.filter(f => ["service", "biller", "amount", "currency", "anchor", "cycle", "trial_end", "cancel_by"].includes(f.name));
export const billMailInstruction = "Also return a separate bills array for explicit recurring service charges, trial or renewal notices. A future payment or trial alone NEVER goes into records. A paid receipt with a renewal may yield both. service is the subscription; biller is who manages billing (Apple, Google Play, or the direct provider), null if unclear. anchor is the next stated payment date. Only use stated values; missing cadence, currency, deadline or amount is null. quote is a short verbatim passage proving recurrence. Marketing offers, newsletters and cancellation confirmations are not new bills. Return empty arrays when appropriate.";

export async function billMailSince(c: ExtensionContext) {
  const since = await billPreference(c, "mail");
  return typeof since === "string" ? since : null;
}

export async function saveMailBill(c: ExtensionContext, item: RecordData, evidence: Record<string, unknown>) {
  try {
    await suggestBill(c, Object.fromEntries(billMailFields.map(f => [f.name, item[f.name] ?? null])), evidence);
  } catch (cause) {
    if (!(cause instanceof ExtensionError && cause.code === "invalid")) throw cause;
  }
}

export function isBillsQuery(tool: ExtensionTool) {
  return tool.kind === "query" && tool.collection === "bills";
}
