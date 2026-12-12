/**
 * Expense book: a desktop notification when a category passes 80% of its monthly limit, and
 * again when it goes over. Each category alerts at most once per level per month. The This month
 * tab shows the same warnings whether or not notifications are on.
 */
import { matchesWhere, rangeStart } from "@/lib/extensions/records";
import type { RecordFilter } from "@/lib/extensions/manifest";
import { claimReminder } from "./bills";
import type { ExtensionContext } from "./runtime";

export const LIMIT_NEAR = 0.8;
const SPEND: RecordFilter[] = [{ field: "kind", not: ["income", "transfer"] }];

export type LimitAlert = { category: string; spent: number; limit: number; level: 80 | 100 };

/** Categories at or past LIMIT_NEAR of their limit this month, most used first. */
export async function categoriesNearLimit(c: ExtensionContext): Promise<LimitAlert[]> {
  const from = rangeStart("month", c.today)!;
  const limits = new Map<string, number>();
  for (const r of await c.records.list("budgets", { limit: 200 })) {
    const key = r.data.category, v = r.data.monthly;
    // The newest limit wins, even 0 (no limit), as in the limits banner.
    if (typeof key === "string" && typeof v === "number" && !limits.has(key)) limits.set(key, v);
  }
  for (const [key, v] of limits) if (v <= 0) limits.delete(key);
  if (!limits.size) return [];
  const spent = new Map<string, number>();
  for (const r of await c.records.list("expenses", { from, to: c.today })) {
    if (!matchesWhere(r.data, SPEND) || typeof r.data.amount !== "number") continue;
    const key = typeof r.data.category === "string" && r.data.category ? r.data.category : "other";
    spent.set(key, (spent.get(key) ?? 0) + r.data.amount);
  }
  return [...limits].map(([category, limit]) => ({ category, limit, spent: Math.round((spent.get(category) ?? 0) * 100) / 100 }))
    .filter((a) => a.spent >= a.limit * LIMIT_NEAR)
    .map((a) => ({ ...a, level: (a.spent > a.limit ? 100 : 80) as 80 | 100 }))
    .sort((a, b) => b.spent / b.limit - a.spent / a.limit);
}

/** Runs on the background tick. Quiet when the user turned alerts off or there is no desktop. */
export async function maintainLimitAlerts(c: ExtensionContext, deps: { notify?: (n: { title: string; body: string; url: string }) => void; locale?: string } = {}) {
  const settings = await c.records.single("settings");
  if (settings?.data.limit_alerts === false) return;
  const notify = deps.notify ?? (await import("../updates-notifications")).desktopNotifier();
  if (!notify) return;
  const month = c.today.slice(0, 7);
  const fresh: LimitAlert[] = [];
  for (const alert of await categoriesNearLimit(c)) {
    const key = `limit-alert:${month}:${alert.category}:${alert.level}`;
    try {
      if (!await claimReminder(c, key)) continue;
    } catch (error) {
      // Still send what was already claimed; with nothing claimed, the next tick retries.
      if (!fresh.length) throw error;
      break;
    }
    fresh.push(alert);
  }
  if (!fresh.length) return;
  const { localizedCopy, resolveLocale, isLocalePreference } = await import("@/lib/preferences");
  let locale = deps.locale;
  if (!locale) {
    const { data } = await c.records.db.from("workspace_settings").select("locale_preference").eq("user_id", c.records.userId).maybeSingle()
      .then((result) => result, () => ({ data: null }));
    locale = resolveLocale(isLocalePreference(data?.locale_preference) ? data.locale_preference : "auto");
  }
  const loc = locale;
  const field = c.manifest.collections.find((x) => x.id === "expenses")?.fields.find((f) => f.name === "category");
  const name = (key: string) => field?.optionLabels?.[key]?.[loc as "en"] ?? field?.optionLabels?.[key]?.en ?? key;
  const currency = typeof settings?.data.currency === "string" ? ` ${settings.data.currency}` : "";
  const money = (v: number) => `${new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(v)}${currency}`;
  const line = (a: LimitAlert) => a.level === 100
    ? localizedCopy(loc, `${name(a.category)} is over its limit: ${money(a.spent)} of ${money(a.limit)}.`, `${name(a.category)}已超出上限：${money(a.spent)} / ${money(a.limit)}。`, `${name(a.category)}が上限を超えました：${money(a.spent)} / ${money(a.limit)}。`)
    : localizedCopy(loc, `${name(a.category)} has used ${Math.round((a.spent / a.limit) * 100)}% of its limit: ${money(a.limit - a.spent)} left.`, `${name(a.category)}已用掉上限的 ${Math.round((a.spent / a.limit) * 100)}%，还剩 ${money(a.limit - a.spent)}。`, `${name(a.category)}は上限の ${Math.round((a.spent / a.limit) * 100)}% を使いました。残り ${money(a.limit - a.spent)}。`);
  notify({
    title: localizedCopy(loc, "Expense book", "记账本", "家計簿"),
    body: fresh.map(line).join(" "),
    url: "/extensions/expenses",
  });
  for (const a of fresh) {
    await c.records.insertOnce("bill_activity", { date: c.today }, `limit-alert:${month}:${a.category}:${a.level}:sent`).catch(() => undefined);
    // Going straight past the limit also settles the 80% alert.
    if (a.level === 100) await c.records.insertOnce("bill_activity", { date: c.today }, `limit-alert:${month}:${a.category}:80:sent`).catch(() => undefined);
  }
}
