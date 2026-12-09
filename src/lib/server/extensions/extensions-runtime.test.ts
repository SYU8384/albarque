// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import type { RecordData } from "@/lib/extensions/records";
import { addDays } from "@/lib/extensions/records";
import { nutritionExtension } from "@/lib/extensions/bundled/nutrition";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { compute, resolveView, type ExtensionContext } from "./runtime";
import { mailJsonSchema, mailPrompt, parseMailRecords, redactNumbers } from "./mail-matcher";
import type { StoredRecord } from "./store";

const TODAY = "2026-12-09";

/** An in-memory stand-in for ExtensionRecords: list(), single() and collection() are all compute and views use. */
function context(manifest: ExtensionManifest, rows: Record<string, RecordData[]>): ExtensionContext {
  const stored = (collection: string) => (rows[collection] ?? []).map((data, i): StoredRecord => ({ id: `${collection}-${i}`, collection, data, source: null, createdAt: "", updatedAt: "" }));
  const records = {
    userId: "user",
    collection: (id: string) => manifest.collections.find((c) => c.id === id)!,
    single: async (id: string) => stored(id)[0],
    list: async (id: string, options: { from?: string; to?: string } = {}) => {
      const field = manifest.collections.find((c) => c.id === id)!.dateField;
      return stored(id).filter((r) => !field || ((!options.from || String(r.data[field]) >= options.from) && (!options.to || String(r.data[field]) <= options.to)))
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
