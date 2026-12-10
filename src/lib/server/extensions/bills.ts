import { EXPENSE_BOOK, knownCancellationPage, nextBillDate, type BillOverview, type BillRow } from "@/lib/extensions/bills";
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

const billIdentity = (service: unknown, biller: unknown) => `bill:${matchText(service)}:${matchText(biller)}`;
export async function suggestBill(c: ExtensionContext, data: RecordData, evidence: Record<string, unknown>, existing?: StoredRecord[]) {
  const service = matchText(data.service);
  if (!service) return;
  const rows = existing ?? await c.records.list("bills");
  if (rows.some(r => matchText(r.data.service) === service && (!data.biller || !r.data.biller || matchText(r.data.biller) === matchText(data.biller)))) return;
  return c.records.insertOnce("bills", { ...data, status: "review" }, billIdentity(data.service, data.biller), evidence);
}

// Three consecutive months, once a month at roughly the same day and price.
// Three visits to a shop within one month do not qualify.
export async function suggestRepeating(c: ExtensionContext, expenses: StoredRecord[], bills: StoredRecord[], currency: string) {
  const groups = new Map<string, StoredRecord[]>();
  for (const r of expenses) {
    const merchant = matchText(r.data.merchant);
    if (!merchant || !(Number(r.data.amount) > 0) || r.data.bill_id) continue;
    const group = groups.get(merchant) ?? [];
    group.push(r);
    groups.set(merchant, group);
  }
  let created = 0;
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    const last = group.slice(0, 3);
    const [a, b, d] = last.map(r => String(r.data.date));
    const gap = (end: string, start: string) => (Date.parse(end) - Date.parse(start)) / 86400000;
    if ([gap(a, b), gap(b, d)].some(days => days < 26 || days > 35)) continue;
    const [amount, ...rest] = last.map(r => Number(r.data.amount));
    if (rest.some(value => Math.abs(value - amount) > amount * .15)) continue;
    const merchant = last[0].data.merchant;
    // A statement merchant doesn't establish who manages a subscription.
    if (await suggestBill(c, { service: merchant, amount, currency: currency || null, anchor: nextBillDate(a, "monthly", addDays(a, 1)), cycle: "monthly", estimated: true },
      { kind: "pattern", quote: last.map(r => `${r.data.date}: ${r.data.amount}`).join(" · ") }, bills)) created++;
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

function deadlineFor(bill: BillRow, today: string) {
  const first = String(bill.data.anchor ?? "");
  if (typeof bill.data.cancel_by === "string" && (bill.data.cancel_by >= today || today <= first)) {
    return { date: bill.data.cancel_by, kind: "cancel" };
  }
  if (typeof bill.data.trial_end === "string" && (bill.data.trial_end >= today || today <= first)) {
    return { date: bill.data.trial_end, kind: "trial" };
  }
  return bill.due ? { date: bill.due, kind: "payment" } : null;
}

export async function billOverview(c: ExtensionContext, findPatterns = false): Promise<BillOverview> {
  const [initial, expenses, settings, mail, desktop, online, activity] = await Promise.all([
    c.records.list("bills"), c.records.list("expenses", { from: addDays(c.today, -370), to: c.today }), c.records.single("settings"),
    billPreference(c, "mail"), billPreference(c, "desktop"), billPreference(c, "online"), c.records.list("bill_activity"),
  ]);
  const currency = String(settings?.data.currency || "");
  const added = findPatterns ? await suggestRepeating(c, expenses, initial, currency) : 0;
  const bills = (added ? await c.records.list("bills") : initial).filter(r => r.data.status !== "dismissed");
  const tracked = bills.filter(r => r.data.status === "active");
  const links = new Map<string, { date: string; amount: number; period: string }>();
  const charges: BillOverview["charges"] = [];
  for (const exp of expenses) {
    const { merchant, date, amount, bill_id: explicit } = exp.data;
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
    const cutoff = String(b.data.cancel_by ?? b.data.trial_end ?? "");
    const recent = nextBillDate(b.data.anchor, b.data.cycle, addDays(c.today, -7));
    const missedPayment = b.data.remind_days != null && recent && recent < c.today && (!lastPayment || lastPayment.period < recent) ? recent : undefined;
    return { id: b.id, data: b.data, due, lastPayment, cancellation: cancellationFor(b, cache, c),
      evidence: typeof b.source?.quote === "string" ? b.source.quote : undefined,
      messageId: typeof b.source?.messageId === "string" ? b.source.messageId : undefined,
      missed: b.data.status === "active" ? missedPayment ?? (cutoff && cutoff < c.today ? cutoff : undefined) : undefined };
  }).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  return { today: c.today, currency, rows, charges: charges.slice(0, 150), preferences: { mail: Boolean(mail), online: !!online, desktop: !!desktop } };
}

/** Runs on the desktop's existing extension tick even when there is no new
 * mail. Skip expired alerts on wake; the bill still shows its deadline. */
export async function maintainBills(c: ExtensionContext, signal?: AbortSignal) {
  const [mail, desktop, online] = await Promise.all([billPreference(c, "mail"), billPreference(c, "desktop"), billPreference(c, "online")]);
  if (!mail && !desktop && !online) return;
  const view = await billOverview(c, Boolean(mail));
  const notify = desktop ? (await import("../updates-notifications")).desktopNotifier() : undefined;
  if (notify) {
    const fresh: { row: BillRow; deadline: NonNullable<ReturnType<typeof deadlineFor>> }[] = [];
    for (const row of view.rows) {
      if (signal?.aborted) return;
      if (row.data.status !== "active" || typeof row.data.remind_days !== "number") continue;
      const deadline = deadlineFor(row, c.today);
      if (!deadline || deadline.date < c.today || addDays(deadline.date, -row.data.remind_days) > c.today) continue;
      const key = `bill-reminder:${row.id}:${deadline.kind}:${deadline.date}`;
      if (await c.records.insertOnce("bill_activity", { date: c.today }, key)) fresh.push({ row, deadline });
    }
    if (fresh.length) {
      const { localizedCopy, resolveLocale, isLocalePreference } = await import("@/lib/preferences");
      const { data } = await c.records.db.from("workspace_settings").select("locale_preference").eq("user_id", c.records.userId).maybeSingle();
      const locale = resolveLocale(isLocalePreference(data?.locale_preference) ? data.locale_preference : "auto");
      const { row, deadline } = fresh[0];
      const label = deadline.kind === "cancel" ? localizedCopy(locale, "Cancel by", "取消截止", "解約期限") : deadline.kind === "trial"
        ? localizedCopy(locale, "Trial ends", "试用结束", "試用終了") : localizedCopy(locale, "Payment due", "付款日", "支払日");
      const body = fresh.length > 1 ? localizedCopy(locale, `${fresh.length} upcoming bill deadlines`, `${fresh.length} 个账单即将到期`, `${fresh.length} 件の支払期限`) :
        `${row.data.service} · ${label} ${deadline.date}`;
      notify({ title: localizedCopy(locale, "Recurring bills", "固定账单", "定期支払い"), body,
        url: `/extensions/expenses?view=bills${fresh.length === 1 ? `&bill=${encodeURIComponent(row.id)}` : ""}` });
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
