// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import type { RecordData } from "@/lib/extensions/records";
import { addDays, rangeEnd, rangeStart } from "@/lib/extensions/records";
import { nutritionExtension } from "@/lib/extensions/bundled/nutrition";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import { compute, resolveView, type ExtensionContext } from "./runtime";
import { extensionHooks } from "./hooks";
import { findDuplicate, pdfText, mailJsonSchema, mailPrompt, matchText, parseMailRecords, redactNumbers, splitStatementFile } from "./mail-matcher";
import { RECORD_READ_LIMIT, type StoredRecord } from "./store";

const TODAY = "2026-12-09";

/** An in-memory stand-in for ExtensionRecords: list(), single() and collection() are all compute and views use. */
function context(manifest: ExtensionManifest, rows: Record<string, RecordData[]>): ExtensionContext {
  const stored = (collection: string) => (rows[collection] ?? []).map((data, i): StoredRecord => ({ id: `${collection}-${i}`, collection, data, source: null, createdAt: "", updatedAt: "" }));
  const records = {
    userId: "user",
    collection: (id: string) => manifest.collections.find((c) => c.id === id)!,
    single: async (id: string) => stored(id)[0],
    list: async (id: string, options: { from?: string; to?: string; limit?: number; match?: { field: string; values: string[] } } = {}) => {
      const field = manifest.collections.find((c) => c.id === id)!.dateField;
      return stored(id).filter((r) => !field || ((!options.from || String(r.data[field]) >= options.from) && (!options.to || String(r.data[field]) <= options.to)))
        .filter((r) => !options.match || options.match.values.includes(String(r.data[options.match.field])))
        .slice(0, options.limit ?? RECORD_READ_LIMIT)
        .sort((a, b) => (field ? String(b.data[field]).localeCompare(String(a.data[field])) : 0));
    },
  };
  return { manifest, install: { extensionId: manifest.id, version: "0.1.0", schemaVersion: 1, enabled: true, pinned: false, pinOrder: 0, grantedPermissions: [...manifest.permissions], settings: {}, installedAt: "" }, records: records as never, today: TODAY, timeZone: "UTC" };
}

const targets = nutritionExtension.tools.find((t) => t.kind === "compute" && t.name === "targets") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;
const profile = { sex: "female", age: 34, height_cm: 168, weight_kg: 66, activity: "moderate", goal: "lose", goal_weight_kg: 61 };

describe("nutrition targets", () => {
  it("asks for the missing profile values", async () => {
    const result = await compute(context(nutritionExtension, { profile: [{ sex: "female", activity: "light", goal: "maintain" }] }), targets);
    expect(result).toEqual({ ok: false, missing: expect.arrayContaining(["age", "height_cm", "weight_kg"]) });
  });

  it("uses the formula until there is enough history", async () => {
    const result = await compute(context(nutritionExtension, { profile: [profile] }), targets);
    if (!result.ok) throw new Error("missing inputs");
    // Mifflin-St Jeor: 10*66 + 6.25*168 - 5*34 - 161 = 1379; x1.55 = 2137. 0.5 kg a week wants -550,
    // capped at 25% of maintenance (-534): 1603, rounded to 1600.
    expect(result.outputs.formula_maintenance).toBe(2137);
    expect(result.outputs.maintenance_kcal).toBe(2137);
    expect(result.outputs.adaptive).toBe(0);
    expect(result.outputs.kcal).toBe(1600);
    expect(result.outputs.weeks_to_goal).toBe(10);
  });

  it("never goes below the floor", async () => {
    const result = await compute(context(nutritionExtension, { profile: [{ ...profile, weight_kg: 45, height_cm: 150, age: 70, activity: "sedentary", goal: "lose_fast" }] }), targets);
    if (!result.ok) throw new Error("missing inputs");
    expect(result.outputs.kcal).toBe(1200);
  });

  it("follows the latest weigh-in and blends in real results once there are two weeks of logs", async () => {
    const meals = Array.from({ length: 20 }, (_, i) => ({ date: addDays(TODAY, -1 - i), meal: "dinner", item: "Dinner", kcal: 1800 }));
    // Losing 0.5 kg a week on 1,800 kcal means real maintenance near 1,800 + 550.
    const weighIns = Array.from({ length: 8 }, (_, i) => ({ date: addDays(TODAY, -i * 3), weight_kg: Math.round((65 + (i * 3 * 0.5) / 7) * 100) / 100 }));
    const result = await compute(context(nutritionExtension, { profile: [profile], food_entries: meals, body_stats: weighIns }), targets);
    if (!result.ok) throw new Error("missing inputs");
    expect(result.outputs.weight_now).toBe(65);
    expect(result.outputs.adaptive).toBe(1);
    expect(result.outputs.trend_kg_week).toBeCloseTo(-0.5, 1);
    expect(result.outputs.observed_maintenance).toBeGreaterThan(2300);
    expect(result.outputs.observed_maintenance).toBeLessThan(2400);
    expect(result.outputs.pace_gap).toBeCloseTo(0, 1);
  });
});

describe("expense views", () => {
  it("projects the month, sums categories against limits and reads the currency", async () => {
    const expenses = [
      { date: "2026-12-01", amount: 300, merchant: "Market", category: "groceries" },
      { date: "2026-12-05", amount: 120, merchant: "Bistro", category: "dining" },
      { date: "2026-12-08", amount: -20, merchant: "Shop", category: "shopping" },
      { date: "2026-11-28", amount: 999, merchant: "Last month", category: "travel" },
    ];
    const ctx = context(expensesExtension, { settings: [{ currency: "eur", month_budget: 1000 }], budgets: [{ category: "dining", monthly: 100 }], expenses });
    const view = await resolveView(ctx, "month", "en");
    const stats = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).filter((b) => b.type === "stat");
    const spent = stats.find((s) => s.type === "stat" && s.label === "Spent this month");
    expect(spent).toMatchObject({ value: 400, unit: "EUR" });
    expect(stats.some((s) => s.type === "stat" && s.label === "Purchases")).toBe(false);
    const heading = stats.find((s) => s.type === "stat" && s.label === "Heading for");
    expect(heading).toMatchObject({ value: Math.round((400 / 9) * 31) });
    const breakdown = view.blocks.find((b) => b.type === "breakdown");
    expect(breakdown).toMatchObject({ total: 400, unit: "EUR" });
    if (breakdown?.type !== "breakdown") throw new Error("no breakdown");
    expect(breakdown.rows.map((r) => [r.key, r.value, r.limit])).toEqual([["groceries", 300, null], ["dining", 120, 100], ["shopping", -20, null]]);
    expect(view.blocks.find((b) => b.type === "callout")).toMatchObject({ tone: "warn" });
  });

  it("shows the purchase count instead of budget figures when there is no budget", async () => {
    const view = await resolveView(context(expensesExtension, { expenses: [{ date: TODAY, amount: 5, merchant: "Café", category: "dining" }] }), "month", "en");
    const labels = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).map((b) => (b.type === "stat" ? b.label : ""));
    expect(labels).toContain("Purchases");
    expect(labels).not.toContain("Left of budget");
    expect(view.blocks.some((b) => b.type === "callout")).toBe(false);
  });
});

describe("mail matching", () => {
  it("cuts long numbers to their last four digits", () => {
    expect(redactNumbers("Card 4111 1111 1111 4821 charged 42.10, ref 1234567")).toBe("Card ••••4821 charged 42.10, ref 1234567");
    expect(redactNumbers("IBAN DE89370400440532013000")).toBe("IBAN DE••••3000");
  });

  it("builds a strict schema from the chosen fields only", () => {
    const schema = mailJsonSchema(expensesExtension).schema as { properties: { records: { items: { required: string[]; additionalProperties: boolean } } } };
    expect(schema.properties.records.items.required).toEqual(expensesExtension.mail!.fields);
    expect(schema.properties.records.items.additionalProperties).toBe(false);
  });

  it("adds an extension's extra mail items, each with a quote, only when asked", () => {
    const extra = extensionHooks(expensesExtension.id)!.mail!;
    const schema = mailJsonSchema(expensesExtension, extra).schema as { required: string[]; properties: Record<string, { items: { required: string[] } }> };
    expect(schema.required).toEqual(["records", "bills"]);
    expect(schema.properties.bills.items.required).toEqual([...extra.fields.map((f) => f.name), "quote"]);
    expect(Object.keys(mailJsonSchema(expensesExtension).schema.properties)).toEqual(["records"]);
  });

  it("keeps the email marked as data and redacted in the prompt", () => {
    const prompt = mailPrompt(expensesExtension, { id: "m1", sender: "alerts@examplebank.com", normalized_from_email: "alerts@examplebank.com", subject: "Card 4111111111114821 used", text_body: "You spent 12.00 at Café on card 4111-1111-1111-4821.", html_body: null, received_at: "2026-12-09T10:00:00Z" }, "Europe/Paris");
    expect(prompt).toContain("untrusted data");
    expect(prompt).not.toContain("4111");
    expect(prompt).toContain("Received: 2026-12-09");
  });

  it("drops fields outside the schema and null values", () => {
    expect(parseMailRecords(expensesExtension, JSON.stringify({ records: [{ amount: 12, merchant: "Café", category: null, password: "x" }] }))).toEqual([{ amount: 12, merchant: "Café" }]);
    expect(parseMailRecords(expensesExtension, "not json")).toBeUndefined();
  });
});

describe("nutrition meals, water and exercise", () => {
  const meal = (offset: number, slot: string, item: string, kcal: number) => ({ date: addDays(TODAY, offset), meal: slot, item, kcal, source: "text" });

  it("groups past meals by day and meal, newest first, with their calories", async () => {
    const food = [meal(-1, "lunch", "Rice", 300), meal(-1, "lunch", "Chicken", 250), meal(-1, "breakfast", "Oats", 200), meal(-3, "dinner", "Soup", 180), meal(-9, "lunch", "Too old", 500)];
    const view = await resolveView(context(nutritionExtension, { profile: [profile], food_entries: food }), "today", "en");
    const repeat = view.blocks.find((b) => b.type === "repeat");
    if (repeat?.type !== "repeat") throw new Error("no repeat block");
    expect(repeat.groups.map((g) => [g.date, g.key, g.items.length, g.total])).toEqual([
      [addDays(TODAY, -1), "breakfast", 1, 200], [addDays(TODAY, -1), "lunch", 2, 550], [addDays(TODAY, -3), "dinner", 1, 180],
    ]);
    expect(repeat.save?.collection).toBe("saved_meals");
  });

  it("counts today's water against a goal from the profile, and offers saved meals as groups", async () => {
    const water = [{ date: TODAY, ml: 250 }, { date: TODAY, ml: 500 }, { date: addDays(TODAY, -1), ml: 1000 }];
    const meals = [{ name: "Usual breakfast", item: "Oats", kcal: 150 }, { name: "Usual breakfast", item: "Milk", kcal: 120 }];
    const view = await resolveView(context(nutritionExtension, { profile: [profile], water, saved_meals: meals }), "today", "en");
    const rings = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).filter((b) => b.type === "ring");
    expect(rings.find((r) => r.type === "ring" && r.label === "Water")).toMatchObject({ goal: "min", value: 750, target: 1850 });
    expect(view.blocks.find((b) => b.type === "add")).toMatchObject({ total: 750, amounts: [150, 250, 500] });
    expect(view.blocks.find((b) => b.type === "quick" && b.group === "name")).toMatchObject({ items: [{ data: { item: "Oats" } }, { data: { item: "Milk" } }] });
  });

  it("shows a saved meal whole even when its older foods are past the read limit", async () => {
    const filler = Array.from({ length: 2000 }, (_, i) => ({ name: "Snack box", item: `Nut ${i}`, kcal: 1 }));
    const meals = [{ name: "Usual breakfast", item: "Oats", kcal: 150 }, ...filler, { name: "Usual breakfast", item: "Milk", kcal: 120 }];
    const view = await resolveView(context(nutritionExtension, { profile: [profile], saved_meals: meals }), "today", "en");
    const quick = view.blocks.find((b) => b.type === "quick" && b.group === "name");
    if (quick?.type !== "quick") throw new Error("no grouped quick block");
    expect(quick.items.filter((i) => i.data.name === "Usual breakfast").map((i) => i.data.item)).toEqual(["Oats", "Milk"]);
    // A group too big for one read is left out rather than shown with foods missing.
    expect(quick.items.some((i) => i.data.name === "Snack box")).toBe(false);
  });

  it("reports water and exercise for the period", async () => {
    const exercise = [{ date: addDays(TODAY, -1), activity: "Run", minutes: 30 }, { date: addDays(TODAY, -2), activity: "Walk", minutes: 45 }, { date: TODAY, activity: "Swim", minutes: 20 }];
    const water = [{ date: addDays(TODAY, -1), ml: 1500 }, { date: addDays(TODAY, -2), ml: 2100 }];
    const ctx = { ...context(nutritionExtension, { profile: [profile], exercise, water }), period: 7 as const };
    const report = nutritionExtension.tools.find((t) => t.kind === "compute" && t.name === "report") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;
    const result = await compute(ctx, report);
    if (!result.ok) throw new Error("missing inputs");
    expect(result.outputs).toMatchObject({ exercise_min: 75, exercise_days: 2, avg_water: 1800 });
    const goals = nutritionExtension.tools.find((t) => t.kind === "compute" && t.name === "daily_goals") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;
    const daily = await compute(ctx, goals);
    if (!daily.ok) throw new Error("missing inputs");
    expect(daily.outputs).toMatchObject({ water_ml: 1850 });
    const week = nutritionExtension.tools.find((t) => t.kind === "compute" && t.name === "exercise_week") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;
    const noProfile = await compute({ ...context(nutritionExtension, { exercise }), period: 7 as const }, week);
    if (!noProfile.ok) throw new Error("the exercise aim needs no profile");
    expect(noProfile.outputs).toMatchObject({ exercise_week_min: 95, exercise_aim_min: 150 });
  });
});

describe("nutrition ranges and reports", () => {
  const day = (offset: number, kcal: number, protein_g: number, extra: RecordData = {}) => ({ date: addDays(TODAY, offset), item: "Meal", kcal, protein_g, ...extra });

  it("draws calories, carbs and fat as ranges, protein and fibre as floors and salt as a ceiling", async () => {
    const view = await resolveView(context(nutritionExtension, { profile: [profile], food_entries: [day(0, 1500, 50, { salt_g: 6.2, fibre_g: 10 })] }), "today", "en");
    const rings = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).filter((b) => b.type === "ring");
    const by = (label: string) => rings.find((r) => r.type === "ring" && r.label === label);
    expect(by("Calories")).toMatchObject({ goal: "range", value: 1500, low: 1440, high: 1760 });
    expect(by("Protein")).toMatchObject({ goal: "min" });
    expect(by("Fat")).toMatchObject({ goal: "range" });
    expect(by("Salt")).toMatchObject({ goal: "max", target: 5, value: 6.2 });
    expect(by("Fibre")).toMatchObject({ goal: "min", value: 10 });
  });

  it("compares this week with the one before and counts the days inside each target", async () => {
    const food = [day(-1, 1500, 120, { fibre_g: 30 }), day(-2, 2400, 60, { salt_g: 7 }), day(-3, 1600, 110), day(-8, 2000, 80), day(-9, 2000, 80), day(0, 9999, 0)];
    const body = [{ date: addDays(TODAY, -10), weight_kg: 67 }, { date: addDays(TODAY, -1), weight_kg: 66 }];
    const ctx = { ...context(nutritionExtension, { profile: [profile], food_entries: food, body_stats: body }), period: 7 as const };
    const report = nutritionExtension.tools.find((t) => t.kind === "compute" && t.name === "report") as Extract<ExtensionManifest["tools"][number], { kind: "compute" }>;
    const result = await compute(ctx, report);
    if (!result.ok) throw new Error("missing inputs");
    // Today is left out; the average is over the days that have logs.
    expect(result.outputs).toMatchObject({ logged: 3, avg_kcal: 1833, kcal_change: -167, kcal_ok: 2, salt_over: 1, fibre_ok: 1, weight_change: -1 });
    const week = await resolveView(ctx, "week", "en");
    expect(week.period).toBe(7);
    expect(week.blocks.find((b) => b.type === "top")).toMatchObject({ rows: [expect.objectContaining({ label: "Meal" })] });
  });

  it("shows the daily aims on Goals as the same ranges Today uses", async () => {
    const view = await resolveView(context(nutritionExtension, { profile: [profile] }), "goals", "en");
    const stats = view.blocks.flatMap((b) => b.type === "row" ? b.blocks : [b]).filter((b) => b.type === "stat");
    const calories = stats.find((b) => b.label === "Daily calories");
    expect(calories?.value).toBeGreaterThan(0);
    expect(calories?.to).toBeGreaterThan(calories?.value ?? Infinity);
    expect(stats.find((b) => b.label === "Protein")?.to).toBeUndefined();
    expect(nutritionExtension.views.map((v) => v.id)).toEqual(["today", "week", "foods", "goals"]);
  });
});

describe("statements and card files", () => {
  const keep = (data: RecordData, sourceId = "mail:a") => ({ data, source: { sourceId } });

  it("matches the same charge from another source, once, and never two alerts", () => {
    const alert = keep({ date: "2026-12-02", amount: 12.5, merchant: "Café Nero", source: "email" });
    const line = { date: "2026-12-04", amount: 12.5, merchant: "CAFE NERO LONDON", source: "statement" };
    expect(findDuplicate(expensesExtension, line, [alert], "mail:b")).toBe(0);
    expect(findDuplicate(expensesExtension, line, [alert], "mail:b", new Set([0]))).toBe(-1);
    expect(findDuplicate(expensesExtension, { ...line, source: "email" }, [alert], "mail:b")).toBe(-1);
    expect(findDuplicate(expensesExtension, { ...line, amount: 12.49 }, [alert], "mail:b")).toBe(-1);
    expect(findDuplicate(expensesExtension, { ...line, date: "2026-12-09" }, [alert], "mail:b")).toBe(-1);
    expect(findDuplicate(expensesExtension, { ...line, merchant: "Bakery" }, [alert], "mail:b")).toBe(-1);
    expect(matchText("ＡＭＡＺＯＮ．ＣＯ．ＪＰ")).toBe(matchText("Amazon.co.jp"));
  });

  it("splits a CSV into a header and rows, keeping quoted line breaks", () => {
    const file = "\uFEFFdate,amount,shop\r\n2026/12/01,100,\"A\nB\"\r\n\r\n2026/12/02,200,C\n";
    expect(splitStatementFile(file)).toEqual({ header: "date,amount,shop", rows: ["2026/12/01,100,\"A\nB\"", "2026/12/02,200,C"], truncated: false });
  });

  it("totals the month by card", async () => {
    const expenses: RecordData[] = [
      { date: "2026-12-01", amount: 30, merchant: "A", category: "groceries", card: "Visa ··4821" },
      { date: "2026-12-02", amount: 20, merchant: "B", category: "dining", card: " Visa  ··4821 " },
      { date: "2026-12-03", amount: 5, merchant: "C", category: "dining", card: "Amex" },
      { date: "2026-12-03", amount: 7, merchant: "D", category: "dining" },
    ];
    const view = await resolveView(context(expensesExtension, { expenses }), "month", "en");
    const cards = view.blocks.find((b) => b.type === "breakdown" && b.label === "By card");
    if (cards?.type !== "breakdown") throw new Error("no card breakdown");
    expect(cards.rows.map((r) => [r.label, r.value])).toEqual([["Visa ··4821", 50], ["Amex", 5]]);
  });
});

describe("PDF statements", () => {
  // A one-page statement saved with the open password "19900101" (AES-128).
  const LOCKED = "JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgMiAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9LaWRzIFsgMyAwIFIgXQovQ291bnQgMQo+PgplbmRvYmoKMyAwIG9iago8PAovVHlwZSAvUGFnZQovUGFyZW50IDIgMCBSCi9NZWRpYUJveCBbIDAgMCA2MTIgNzkyIF0KL0NvbnRlbnRzIDQgMCBSCi9SZXNvdXJjZXMgPDwKL0ZvbnQgPDwKL0YxIDUgMCBSCj4+Cj4+Cj4+CmVuZG9iago0IDAgb2JqCjw8Ci9MZW5ndGggOTYKPj4Kc3RyZWFtCs6Z2As83ypAqTa75zgdHtOeFlczlNs7ToI7WvHtkbLH59hwkA7amWyw8g/Q4P2ja116eLOuaAXvOXJ+S12K2L+4MTJGaDOeTT3VTNfoDxWpWDXLyxhYWTLmW+80F/gmOwplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9WIDQKL1IgNAovTGVuZ3RoIDEyOAovUCA0Mjk0OTY3MjkyCi9GaWx0ZXIgL1N0YW5kYXJkCi9PIDw0ZmU5ZGYxZDkwNzc3ZGU3ODE4NDkwNDc2YjUwMGEwM2IwMWE5MTdhMTc2NGQyYzliOGE2NGI4ZTZlMTFmMTBmPgovVSA8YjAyOGUyYTQ4MDVkZjc5NDNlMGE2YzBjNTgwODk3NzUyOGJmNGU1ZTRlNzU4YTQxNjQwMDRlNTZmZmZhMDEwOD4KL0NGIDw8Ci9TdGRDRiA8PAovQXV0aEV2ZW50IC9Eb2NPcGVuCi9DRk0gL0FFU1YyCi9MZW5ndGggMTYKPj4KPj4KL1N0bUYgL1N0ZENGCi9TdHJGIC9TdGRDRgo+PgplbmRvYmoKeHJlZgowIDcKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNjQgMDAwMDAgbiAKMDAwMDAwMDEyMyAwMDAwMCBuIAowMDAwMDAwMjUxIDAwMDAwIG4gCjAwMDAwMDAzOTcgMDAwMDAgbiAKMDAwMDAwMDQ2NyAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDcKL1Jvb3QgMSAwIFIKL0lEIFsgPDYzMzUzNDM1Mzc2MTM5MzYzMjY1MzkzMjYzMzgzNjM2MzYzNTMzMzE2NDYxMzIzNTY2NjMzNTY1NjIzODY0MzA+IDw2MzM1MzQzNTM3NjEzOTM2MzI2NTM5MzI2MzM4MzYzNjM2MzUzMzMxNjQ2MTMyMzU2NjYzMzU2NTYyMzg2NDMwPiBdCi9FbmNyeXB0IDYgMCBSCj4+CnN0YXJ0eHJlZgo3NzQKJSVFT0YK";
  const bytes = () => new Uint8Array(Buffer.from(LOCKED, "base64"));

  it("reports a locked PDF and opens it with the right password", async () => {
    expect(await pdfText(bytes())).toBe("locked");
    expect(await pdfText(bytes(), "wrong")).toBe("locked");
    expect(await pdfText(bytes(), "19900101")).toContain("CAFE NERO 12.50");
  });
});

describe("journal views", () => {
  const body = (words: string) => JSON.stringify({ v: 1, blocks: [{ t: "p", text: words }] });
  const PHOTO = "m_0123456789abcdef01234567.jpg";
  const entries: RecordData[] = [
    { date: "2026-12-09", author: "you", mood: "great", body: body("Dinner with Ken"), photos: PHOTO },
    { date: "2026-12-09", author: "you", mood: "okay", body: body("Later the same day") },
    { date: "2026-12-02", author: "you", mood: "low" },
    { date: "2025-12-09", author: "you", mood: "good", body: body("A year ago") },
    { date: "2024-12-09", author: "you", body: body("Two years ago") },
    { date: "2026-11-30", author: "you", body: body("Last month") },
  ];

  it("fills a month with each day's mark, first photo and count", async () => {
    const view = await resolveView({ ...context(diaryExtension, { entries }), at: "2026-12-15" }, "month", "en");
    const month = view.blocks[0] as Extract<typeof view.blocks[number], { type: "month" }>;
    expect(month.month).toBe("2026-12");
    expect(month.days.map((d) => d.date)).toEqual(["2026-12-02", "2026-12-09"]);
    expect(month.days[1]).toMatchObject({ count: 2, media: PHOTO, excerpt: "Dinner with Ken" });
  });

  it("shows this day a month and six months ago and in earlier years", async () => {
    const view = await resolveView(context(diaryExtension, { entries: [...entries, { date: "2026-11-09", author: "you", body: body("A month ago") }, { date: "2026-06-09", author: "you", mood: "good" }] }), "today", "en");
    const memories = view.blocks.find((b) => b.type === "onthisday") as Extract<typeof view.blocks[number], { type: "onthisday" }>;
    expect(memories.entries.map((e) => e.date)).toEqual(["2026-11-09", "2026-06-09", "2025-12-09", "2024-12-09"]);
    const composer = view.blocks.find((b) => b.type === "composer") as Extract<typeof view.blocks[number], { type: "composer" }>;
    expect(composer.entries).toHaveLength(2);
    expect(composer.entries[0].data).toBeDefined();
  });

  it("pins places found in shown entries, with who was there and what is still to look up", async () => {
    const mentions: RecordData[] = [
      { date: "2026-12-09", entry: "entries-0", kind: "place", label: "Ichiran Shibuya", geo: "found", lat: 35.66, lon: 139.7 },
      { date: "2026-12-09", entry: "entries-0", kind: "person", label: "Ken" },
      { date: "2026-12-09", entry: "entries-1", kind: "place", label: "Station ramen" },
      { date: "2026-12-02", entry: "entries-2", kind: "place", label: "Nowhere", geo: "none" },
    ];
    const view = await resolveView(context(diaryExtension, { entries, mentions }), "trends", "en");
    const map = view.blocks.find((b) => b.type === "map") as Extract<typeof view.blocks[number], { type: "map" }>;
    expect(map.pins).toEqual([{ key: "ichiran shibuya", label: "Ichiran Shibuya", lat: 35.66, lon: 139.7, entries: ["entries-0"] }]);
    expect(map.entries.map((e) => e.id)).toEqual(["entries-0"]);
    expect(map.people).toEqual([{ name: "Ken", entries: ["entries-0"] }]);
    expect(map).toMatchObject({ waiting: 1, unfound: ["Nowhere"], lookups: false });
  });

  it("lists the years a book can cover, leaving out Alba's entries still waiting", async () => {
    const waiting = { date: "2023-05-01", author: "alba", status: "proposed", body: body("Not kept yet") };
    const view = await resolveView(context(diaryExtension, { entries: [...entries, waiting] }), "book", "en");
    const book = view.blocks[0] as Extract<typeof view.blocks[number], { type: "book" }>;
    expect(book.years).toEqual([{ year: "2026", entries: 4 }, { year: "2025", entries: 1 }, { year: "2024", entries: 1 }]);
  });

  it("colours a year by the newest mark of each day", async () => {
    const view = await resolveView(context(diaryExtension, { entries }), "trends", "en");
    expect(view.blocks.map((b) => b.type)).toEqual(["pixels", "trends", "map"]);
    const pixels = view.blocks[0] as Extract<typeof view.blocks[number], { type: "pixels" }>;
    expect(pixels.year).toBe("2026");
    expect(pixels.days.find((d) => d.date === "2026-12-09")?.mark).toBe("great");
  });

  it("lists every entry for the timeline, with excerpts instead of whole pages", async () => {
    const view = await resolveView(context(diaryExtension, { entries }), "timeline", "en");
    const timeline = view.blocks[0] as Extract<typeof view.blocks[number], { type: "timeline" }>;
    expect(timeline.entries).toHaveLength(6);
    expect(timeline.entries[0].data).toBeUndefined();
  });
});

describe("monthly expense report", () => {
  it("compares a part month with the same days of last month, and a full month with the one before", () => {
    expect([rangeStart("period", "2026-03-31", "month"), rangeEnd("period", "2026-03-31", "month")]).toEqual(["2026-03-01", undefined]);
    expect([rangeStart("prev_period", "2026-03-31", "month"), rangeEnd("prev_period", "2026-03-31", "month")]).toEqual(["2026-02-01", "2026-02-28"]);
    expect([rangeStart("prev_period", "2026-03-10", "month"), rangeEnd("prev_period", "2026-03-10", "month")]).toEqual(["2026-02-01", "2026-02-10"]);
    expect([rangeStart("period", "2026-01-15", "last_month"), rangeEnd("period", "2026-01-15", "last_month")]).toEqual(["2025-12-01", "2025-12-31"]);
    expect([rangeStart("prev_period", "2026-01-15", "last_month"), rangeEnd("prev_period", "2026-01-15", "last_month")]).toEqual(["2025-11-01", "2025-11-30"]);
  });

  it("totals last month by category against the month before", async () => {
    const expenses: RecordData[] = [
      { date: "2026-11-03", amount: 120, merchant: "Bistro", category: "dining" },
      { date: "2026-11-20", amount: 80, merchant: "Market", category: "groceries" },
      { date: "2026-10-05", amount: 50, merchant: "Bistro", category: "dining" },
      { date: "2026-10-28", amount: 100, merchant: "Market", category: "groceries" },
      { date: "2026-12-02", amount: 999, merchant: "This month", category: "travel" },
    ];
    const ctx = { ...context(expensesExtension, { settings: [{ currency: "EUR" }], expenses }), period: "last_month" as const };
    const view = await resolveView(ctx, "report", "en");
    expect(view.period).toBe("last_month");
    const stats = view.blocks.flatMap((b) => (b.type === "row" ? b.blocks : [])).filter((b) => b.type === "stat");
    expect(stats.find((s) => s.type === "stat" && s.label === "Spent")).toMatchObject({ value: 200 });
    expect(stats.find((s) => s.type === "stat" && s.label === "Compared with before")).toMatchObject({ value: 50 });
    const byCategory = view.blocks.find((b) => b.type === "breakdown");
    if (byCategory?.type !== "breakdown") throw new Error("no breakdown");
    expect(byCategory.rows.map((r) => [r.key, r.value, r.before])).toEqual([["dining", 120, 50], ["groceries", 80, 100]]);
    expect(byCategory.totalBefore).toBe(150);
  });
});
