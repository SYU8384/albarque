import { describe, expect, it } from "vitest";
import { checkFormula, evaluateFormula, FormulaInputMissing } from "./formula";
import { ManifestError, validateManifest, type ExtensionManifest } from "./manifest";
import { checkRecord, cleanSender, rangeStart } from "./records";
import { expensesExtension } from "./bundled/expenses";
import { nutritionExtension } from "./bundled/nutrition";

const clone = <T,>(value: T): T => structuredClone(value);
const problems = (manifest: unknown) => {
  try { validateManifest(manifest); return []; } catch (error) { return (error as ManifestError).problems; }
};

describe("bundled extensions", () => {
  it.each([nutritionExtension, expensesExtension])("$id passes the same validation as an outside package", (manifest) => {
    expect(problems(manifest)).toEqual([]);
  });

  it("never asks for a price: there is no field for one, only an optional donation link", () => {
    for (const manifest of [nutritionExtension, expensesExtension]) expect(Object.keys(manifest)).not.toContain("price");
  });
});

describe("validateManifest", () => {
  it("ties mail.match to a mail section", () => {
    const noSection = clone(expensesExtension) as ExtensionManifest;
    delete noSection.mail;
    noSection.views = noSection.views.filter((v) => v.id !== "sources");
    expect(problems(noSection)).toContain("mail.match and the mail section go together");
    const noPermission = clone(expensesExtension);
    noPermission.permissions = ["ai"];
    expect(problems(noPermission)).toContain("mail.match and the mail section go together");
  });

  it("rejects mail fields the target collection does not have", () => {
    const manifest = clone(expensesExtension);
    manifest.mail!.fields = ["amount", "secret"];
    expect(problems(manifest)).toContain("mail.fields must name fields of mail.into");
  });

  it("checks unit references", () => {
    const manifest = clone(expensesExtension);
    manifest.views[1].blocks[1] = { ...(manifest.views[1].blocks[1] as object), unit: "=expenses.merchant" } as never;
    expect(problems(manifest).some((p) => p.includes("unit =expenses.merchant"))).toBe(true);
  });

  it("knows the compute builtins and rejects unknown names", () => {
    const manifest = clone(nutritionExtension);
    const targets = manifest.tools.find((t) => t.kind === "compute")!;
    if (targets.kind !== "compute") throw new Error("no compute tool");
    targets.formulas.push(["ok", "day_of_month + days_in_month"], ["bad", "secret_input * 2"]);
    const found = problems(manifest);
    expect(found.some((p) => p.includes("targets.bad"))).toBe(true);
    expect(found.some((p) => p.includes("targets.ok"))).toBe(false);
  });

  it("checks repeat, add and grouped quick blocks", () => {
    const manifest = clone(nutritionExtension);
    const today = manifest.views[0].blocks;
    today.push(
      { type: "repeat", label: { en: "Again" }, collection: "food_entries", by: "item", title: "item", copy: ["date"] },
      { type: "add", label: { en: "Add" }, collection: "profile", field: "age", amounts: [0] },
      { type: "quick", label: { en: "Q" }, from: "saved_meals", into: "food_entries", title: "item", map: {}, group: "kcal" },
    );
    const found = problems(manifest);
    expect(found.some((p) => p.includes("groups by an enum field"))).toBe(true);
    expect(found.some((p) => p.includes("copies known fields other than the date"))).toBe(true);
    expect(found.some((p) => p.includes("adds a number field of a dated list collection"))).toBe(true);
    expect(found.some((p) => p.includes("needs 1-6 positive amounts"))).toBe(true);
    expect(found.some((p) => p.includes("groups by a text or enum field of saved_meals"))).toBe(true);
  });

  it("rejects funding links off the named platform", () => {
    const manifest = clone(nutritionExtension);
    manifest.funding = { platform: "ko-fi", url: "https://example.com/pay" };
    expect(problems(manifest)).toContain("funding needs an https link on the named platform, with no query string");
  });
});

describe("formulas", () => {
  it("evaluates arithmetic and functions", () => {
    expect(evaluateFormula("round(10 * w + 6.25 * h - 5 * a - 161)", { w: 66, h: 168, a: 34 })).toBe(1379);
    expect(evaluateFormula("min(max(x, 1), 3)", { x: 5 })).toBe(3);
  });

  it("evaluates only the branch when() picks", () => {
    expect(evaluateFormula("when(x, 1 / x, missing)", { x: 2 })).toBe(0.5);
    expect(evaluateFormula("when(x, missing, 7)", { x: 0 })).toBe(7);
    expect(() => evaluateFormula("when(x, missing, 7)", { x: 1 })).toThrow(FormulaInputMissing);
  });

  it("rejects anything that is not a formula", () => {
    expect(checkFormula("process.exit()", new Set())).toBeTruthy();
    expect(checkFormula("x ** 2", new Set(["x"]))).toBeTruthy();
    expect(checkFormula("x * 2", new Set(["x"]))).toBeUndefined();
  });
});

describe("records", () => {
  it("starts a month range on the first", () => {
    expect(rangeStart("month", "2026-12-09")).toBe("2026-12-01");
    expect(rangeStart("7d", "2026-12-09")).toBe("2026-12-03");
  });

  it("accepts sender addresses and whole domains only", () => {
    expect(cleanSender(" Alerts@ExampleBank.com ")).toBe("alerts@examplebank.com");
    expect(cleanSender("@examplebank.co.uk")).toBe("@examplebank.co.uk");
    for (const bad of ["examplebank.com", "a@b", "x@y.com, z@w.com", "@", 42]) expect(cleanSender(bad)).toBeUndefined();
  });

  it("checks values against the collection", () => {
    const expenses = expensesExtension.collections.find((c) => c.id === "expenses")!;
    expect(checkRecord(expenses, { date: "2026-12-09", amount: 12.5, merchant: "Café", category: "dining" }).ok).toBe(true);
    const bad = checkRecord(expenses, { date: "2026-12-09", amount: "lots", merchant: "Café", category: "caviar", secret: 1 });
    expect(bad.ok).toBe(false);
  });
});
