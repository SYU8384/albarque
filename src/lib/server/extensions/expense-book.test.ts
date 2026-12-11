// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import { validateManifest } from "@/lib/extensions/manifest";
import { matchesWhere, type RecordData } from "@/lib/extensions/records";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { compute, resolveView, runExtensionTool, type ExtensionContext } from "./runtime";
import { findDuplicate } from "./mail-matcher";
import { repeatingCandidates } from "./bills";
import { paymentLinkProblem } from "@/lib/extensions/bills";
import { categoriesNearLimit, maintainLimitAlerts } from "./limit-alerts";
import { rankSuggestions, tallySenders, displayName } from "./sender-suggestions";
import type { StoredRecord } from "./store";

const TODAY = "2026-12-11";
type Row = Record<string, unknown>;

/** An in-memory stand-in for ExtensionRecords with the calls these features use. */
function context(rows: Record<string, Row[]>, manifest: ExtensionManifest = expensesExtension): ExtensionContext {
  const kept = new Map<string, StoredRecord>();
  const stored = (collection: string) => [
    ...(rows[collection] ?? []).map(({ _source, ...data }, i): StoredRecord => ({ id: `${collection}-${i}`, collection, data: data as RecordData, source: (_source as Record<string, unknown>) ?? null, createdAt: "", updatedAt: "" })),
    ...[...kept.values()].filter((r) => r.collection === collection),
  ];
  const records = {
    userId: "user",
    db: {},
    manifest,
    collection: (id: string) => manifest.collections.find((c) => c.id === id)!,
    single: async (id: string) => stored(id)[0],
    keyedId: (key: string) => `k:${key}`,
    get: async (collection: string, id: string) => stored(collection).find((r) => r.id === id),
    insertOnce: async (collection: string, data: RecordData, key: string) => {
      if (kept.has(`k:${key}`)) return undefined;
      const record = { id: `k:${key}`, collection, data, source: null, createdAt: new Date().toISOString(), updatedAt: "" };
      kept.set(record.id, record);
      return record;
    },
    list: async (id: string, options: { from?: string; to?: string } = {}) => {
      const field = manifest.collections.find((c) => c.id === id)!.dateField;
      return stored(id).filter((r) => !field || ((!options.from || String(r.data[field]) >= options.from) && (!options.to || String(r.data[field]) <= options.to)))
        .sort((a, b) => (field ? String(b.data[field]).localeCompare(String(a.data[field])) : 0));
    },
  };
  return { manifest, install: { extensionId: manifest.id, version: "0.3.0", schemaVersion: 1, enabled: true, pinned: false, pinOrder: 0, grantedPermissions: [...manifest.permissions], settings: {}, installedAt: "" }, records: records as never, today: TODAY, timeZone: "UTC" };
}

const tool = (name: string) => expensesExtension.tools.find((t) => t.name === name)!;
const monthStatus = tool("month_status") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;

describe("record filters", () => {
  it("treats an empty value as passing not, failing is, and unset", () => {
    expect(matchesWhere({ kind: null }, [{ field: "kind", not: ["income"] }])).toBe(true);
    expect(matchesWhere({}, [{ field: "kind", is: ["income"] }])).toBe(false);
    expect(matchesWhere({ kind: "income" }, [{ field: "kind", is: ["income"] }])).toBe(true);
    expect(matchesWhere({ owed: 0, settled: null }, [{ field: "owed", set: true }, { field: "settled", not: [true] }])).toBe(true);
    expect(matchesWhere({ owed: 10, settled: true }, [{ field: "owed", set: true }, { field: "settled", not: [true] }])).toBe(false);
  });

  it("rejects filters on unknown fields or with two conditions", () => {
    const base = structuredClone(expensesExtension) as ExtensionManifest;
    const bad = (where: unknown) => {
      const m = structuredClone(base);
      (m.tools.find((t) => t.name === "daily_spend") as { where?: unknown }).where = where;
      return () => validateManifest(m);
    };
    expect(bad([{ field: "nope", is: ["x"] }])).toThrow(/where/);
    expect(bad([{ field: "kind", is: ["income"], not: ["spend"] }])).toThrow(/where/);
    expect(bad([{ field: "kind", is: ["income"] }])).not.toThrow();
  });
});

describe("income, transfers and shared costs", () => {
  const expenses: Row[] = [
    { date: "2026-12-02", amount: 300, merchant: "Market", category: "groceries" },
    { date: "2026-12-03", amount: 5000, merchant: "Suica", kind: "transfer" },
    { date: "2026-12-05", amount: 250000, merchant: "Salary", kind: "income" },
    { date: "2026-12-06", amount: 40, merchant: "Bistro", category: "dining", kind: "spend", paid: 120, owed: 80, settled: false },
    { date: "2026-11-20", amount: 30, merchant: "Cafe", category: "dining", paid: 60, owed: 30, settled: true },
  ];

  it("counts only spending, with the user's share of a shared cost", async () => {
    const result = await compute(context({ settings: [{ currency: "JPY", month_budget: 1000 }], expenses }), monthStatus);
    if (!result.ok) throw new Error("missing inputs");
    expect(result.outputs.spent_month).toBe(340);
    expect(result.outputs.count).toBe(2);
    expect(result.outputs.income).toBe(250000);
    expect(result.outputs.owed_to_you).toBe(80);
  });

  it("keeps income and transfers out of spending tools", async () => {
    const ctx = context({ expenses });
    const byCategory = await runExtensionTool(ctx, tool("spend_by_category"), { from: "2026-12-01", to: TODAY }, "k") as { total: { amount: number }; groups: { category: string | null }[] };
    expect(byCategory.total.amount).toBe(340);
    expect(byCategory.groups.map((g) => g.category)).toEqual(["groceries", "dining"]);
    const found = await runExtensionTool(ctx, tool("find_expenses"), { from: "2026-12-01", to: TODAY }, "k") as { records: unknown[] };
    expect(found.records).toHaveLength(4);
  });

  it("shows income, transfers and what is owed in their own lists", async () => {
    const view = await resolveView(context({ settings: [{ currency: "JPY" }], expenses }), "month", "en");
    const lists = view.blocks.filter((b) => b.type === "list");
    const titles = lists.map((b) => b.type === "list" ? [b.label, b.rows.length] : []);
    expect(titles).toEqual([["This month", 2], ["Owed to you", 1], ["Income and transfers this month", 2]]);
    const stats = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).filter((b) => b.type === "stat");
    expect(stats.find((s) => s.type === "stat" && s.label === "Income this month")).toMatchObject({ value: 250000, unit: "JPY" });
  });

  it("leaves out the owed list when nothing is owed", async () => {
    const view = await resolveView(context({ settings: [{ currency: "JPY" }], expenses: [expenses[0]] }), "month", "en");
    expect(view.blocks.some((b) => b.type === "list" && b.label === "Owed to you")).toBe(false);
  });

  it("matches a statement line to a shared cost by what was paid in total", () => {
    const shared = { data: { date: "2026-12-06", amount: 40, paid: 120, merchant: "Bistro", source: "email" }, source: { sourceId: "mail:a" } };
    expect(findDuplicate(expensesExtension, { date: "2026-12-07", amount: 120, merchant: "BISTRO TOKYO", source: "statement" }, [shared], "mail:b")).toBe(0);
  });

  it("doesn't take a separate charge the size of the user's share for the shared one", () => {
    const shared = { data: { date: "2026-12-06", amount: 40, paid: 120, merchant: "Bistro", source: "email" }, source: { sourceId: "mail:a" } };
    expect(findDuplicate(expensesExtension, { date: "2026-12-07", amount: 40, merchant: "BISTRO TOKYO", source: "statement" }, [shared], "mail:b")).toBe(-1);
  });

  it("links and finds bills by what a split payment paid in total", () => {
    expect(paymentLinkProblem({ amount: 0, paid: 120 }, null, { id: "b", data: { status: "active" } })).toBeUndefined();
    expect(paymentLinkProblem({ amount: 0 }, null, { id: "b", data: { status: "active" } })).toBeTruthy();
    const months = ["2026-12-02", "2026-11-02", "2026-10-02"].map((date, i) => ({ id: `e${i}`, collection: "expenses", data: { date, merchant: "Gym", amount: 20 + i * 15, paid: 120 }, source: null, createdAt: "", updatedAt: "" }));
    expect(repeatingCandidates(months, [], "JPY")[0]?.data.amount).toBe(120);
  });

  it("never treats income as a copy of a purchase", () => {
    const bought = { data: { date: "2026-12-06", amount: 10, merchant: "Acme", source: "statement" }, source: { sourceId: "file:a" } };
    expect(findDuplicate(expensesExtension, { date: "2026-12-06", amount: 10, merchant: "Acme", source: "email", kind: "income" }, [bought], "mail:b")).toBe(-1);
    expect(findDuplicate(expensesExtension, { date: "2026-12-06", amount: 10, merchant: "Acme", source: "email", kind: "spend" }, [bought], "mail:b")).toBe(0);
  });
});

describe("currency setup", () => {
  it("asks for the currency first until it is saved", async () => {
    const view = await resolveView(context({ expenses: [] }), "report", "ja");
    expect(view.blocks[0]).toMatchObject({ type: "setup", fields: ["currency"], label: "どの通貨を使いますか？" });
    const done = await resolveView(context({ settings: [{ currency: "JPY" }] }), "report", "ja");
    expect(done.blocks.some((b) => b.type === "setup")).toBe(false);
  });
});

describe("category limits", () => {
  const rows = {
    settings: [{ currency: "JPY" }],
    budgets: [{ category: "dining", monthly: 100 }, { category: "groceries", monthly: 1000 }, { category: "transport", monthly: 50 }],
    expenses: [
      { date: "2026-12-02", amount: 85, merchant: "Bistro", category: "dining" },
      { date: "2026-12-03", amount: 300, merchant: "Market", category: "groceries" },
      { date: "2026-12-04", amount: 60, merchant: "Train", category: "transport" },
      { date: "2026-12-04", amount: 900, merchant: "PASMO", category: "transport", kind: "transfer" },
    ] as Row[],
  };

  it("warns from 80% of a limit and when over, ignoring transfers", async () => {
    expect((await categoriesNearLimit(context(rows))).map((a) => [a.category, a.level])).toEqual([["transport", 100], ["dining", 80]]);
    const view = await resolveView(context(rows), "month", "en");
    expect(view.blocks.find((b) => b.type === "limits")).toMatchObject({ unit: "JPY", rows: [{ key: "transport", value: 60, limit: 50 }, { key: "dining", value: 85, limit: 100 }] });
  });

  it("takes a newer limit of 0 as no limit, like the banner", async () => {
    const cleared = { ...rows, budgets: [{ category: "dining", monthly: 0 }, ...rows.budgets] };
    expect((await categoriesNearLimit(context(cleared))).map((a) => a.category)).toEqual(["transport"]);
  });

  it("notifies once per category and level a month, unless turned off", async () => {
    const ctx = context(rows);
    const notify = vi.fn();
    await maintainLimitAlerts(ctx, { notify, locale: "en" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].body).toContain("Transport is over its limit");
    expect(notify.mock.calls[0][0].body).toContain("Eating out has used 85%");
    await maintainLimitAlerts(ctx, { notify, locale: "en" });
    expect(notify).toHaveBeenCalledTimes(1);
    const off = vi.fn();
    await maintainLimitAlerts(context({ ...rows, settings: [{ currency: "JPY", limit_alerts: false }] }), { notify: off, locale: "en" });
    expect(off).not.toHaveBeenCalled();
  });

  it("names every category it marks as sent", async () => {
    const many = {
      settings: [{ currency: "JPY" }],
      budgets: ["a", "b", "c", "d"].map((category) => ({ category, monthly: 10 })),
      expenses: ["a", "b", "c", "d"].map((category) => ({ date: "2026-12-02", amount: 20, merchant: "Shop", category })) as Row[],
    };
    const notify = vi.fn();
    await maintainLimitAlerts(context(many), { notify, locale: "en" });
    for (const name of ["a", "b", "c", "d"]) expect(notify.mock.calls[0][0].body).toContain(`${name} is over its limit`);
  });
});

describe("cards and senders", () => {
  it("groups spending by card and by the sender it came from", async () => {
    const view = await resolveView(context({
      settings: [{ currency: "JPY" }],
      mail_senders: [{ address: "alerts@bank.example", label: "Bank alerts" }, { address: "@shop.example" }, { address: "billing@quiet.example" }],
      expenses: [
        { date: "2026-12-02", amount: 100, merchant: "Market", card: "Visa ··4821", _source: { kind: "mail", messageId: "m1", sender: "alerts@bank.example" } },
        { date: "2026-11-02", amount: 50, merchant: "Cafe", card: "visa ··4821", _source: { kind: "mail", messageId: "m2", sender: "alerts@bank.example" } },
        { date: "2026-12-03", amount: 20, merchant: "Shop", _source: { kind: "mail", messageId: "m3", sender: "@shop.example" } },
        { date: "2026-12-04", amount: 9000, merchant: "Salary", kind: "income", card: "Visa ··4821", _source: { kind: "mail", messageId: "m4", sender: "alerts@bank.example" } },
      ],
    }), "sources", "en");
    const block = view.blocks.find((b) => b.type === "sources");
    if (block?.type !== "sources") throw new Error("no sources");
    expect(block.groups.map((g) => [g.kind, g.label, g.month, g.total, g.count])).toEqual([
      ["card", "Visa ··4821", 100, 150, 2],
      ["sender", "Bank alerts", 100, 150, 2],
      ["sender", "@shop.example", 20, 20, 1],
      ["sender", "billing@quiet.example", 0, 0, 0],
    ]);
    expect(block.groups[1].senderIds).toEqual(["mail_senders-0"]);
  });
});

describe("sender suggestions", () => {
  const mail = (from: string, subject: string, day = 1) => ({ normalized_from_email: from.replace(/.*</, "").replace(/>/g, ""), sender: from, subject, received_at: `2026-12-${String(day).padStart(2, "0")}T09:00:00Z` });

  it("finds cards, banks, shops and subscriptions from senders and subjects", () => {
    const rows = [
      mail("\"Example Card\" <info@card.example>", "【Example Card】ご利用のお知らせ 4111111111114821", 3),
      mail("\"Example Card\" <info@card.example>", "【Example Card】ご利用のお知らせ", 2),
      mail("Bank <notice@bank.example>", "Deposit received", 2),
      mail("Shop <orders@shop.example>", "Your order #123 receipt", 4),
      mail("Shop News <news@shop.example>", "Big sale this weekend", 4),
      mail("Stream <no-reply@netflix.com>", "Your membership renews soon", 1),
      mail("Friend <friend@gmail.com>", "Receipt from dinner", 5),
      mail("Listed <alerts@listed.example>", "Card transaction", 5),
    ];
    const ranked = rankSuggestions(tallySenders(rows, (a) => a === "alerts@listed.example"));
    expect(ranked.map((s) => [s.address, s.kind])).toEqual([
      ["info@card.example", "card"],
      ["orders@shop.example", "shop"],
      ["notice@bank.example", "bank"],
      ["no-reply@netflix.com", "subscription"],
    ]);
    expect(ranked[0]).toMatchObject({ name: "Example Card", count: 2, last: "2026-12-03" });
    // The newest subject is the one shown, with its long number cut to the last four digits.
    expect(ranked[0].subject).toContain("4821");
    expect(ranked[0].subject).not.toContain("4111111111114821");
  });

  it("shows a receipt subject even when an offer came later", () => {
    const tallies = tallySenders([
      mail("Shop <news@shop.example>", "Big winter sale", 9),
      mail("Shop <news@shop.example>", "Your order receipt", 2),
    ], () => false);
    expect(tallies.get("news@shop.example")?.subject).toBe("Your order receipt");
  });

  it("reads the display name from the From header", () => {
    expect(displayName("\"Visa Alerts\" <alerts@visa.example>", "alerts@visa.example")).toBe("Visa Alerts");
    expect(displayName("alerts@visa.example", "alerts@visa.example")).toBe("visa.example");
  });
});
