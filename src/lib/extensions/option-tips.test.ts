import { describe, expect, it } from "vitest";
import { activeDismissals, findTips, nextTipsState, tipsToShow, type TipInput, type TipOption, type TipRecord } from "./option-tips";

const TODAY = "2026-12-11";
const KEYS = ["groceries", "dining", "travel", "education", "gifts", "shopping", "other"];
const options = (hidden: string[] = []): TipOption[] => KEYS.map((key) => ({ key, label: key[0].toUpperCase() + key.slice(1), hidden: hidden.includes(key), builtIn: true }));
const rec = (key: string, text: string, amount = 10, date = "2026-12-01"): TipRecord => ({ key, text, amount, date });

function input(records: TipRecord[], extra: Partial<TipInput> = {}): TipInput {
  return { options: options(), records, today: TODAY, oldest: "2026-01-01", fallback: "other", catchAll: ["other", "shopping"], limited: new Set(), dismissed: new Set(), ...extra };
}

/** 30 entries spread over the usual categories, so shares are meaningful. */
const usual = () => Array.from({ length: 30 }, (_, i) => rec(i % 2 ? "groceries" : "dining", `Shop ${i % 5}`, 20));

describe("category suggestions", () => {
  it("suggests hiding categories unused for 90 days, but not the fallback, limited ones or new ones", () => {
    const opts = options();
    opts.push({ key: "Pets", label: "Pets", hidden: false, builtIn: false, addedAt: "2026-11-20T00:00:00Z" });
    const tips = findTips(input(usual(), { options: opts, limited: new Set(["travel"]) }));
    const unused = tips.find((t) => t.kind === "unused");
    expect(unused?.kind === "unused" && unused.options.map((o) => o.key)).toEqual(["education", "gifts", "shopping"]);
  });

  it("waits for 90 days of records before calling anything unused", () => {
    expect(findTips(input(usual(), { oldest: "2026-10-01" })).some((t) => t.kind === "unused")).toBe(false);
    expect(findTips(input([], { oldest: null })).length).toBe(0);
  });

  it("always leaves a few categories to choose from", () => {
    const tips = findTips(input([rec("groceries", "A")], { options: options(["dining", "travel", "education"]) }));
    const unused = tips.find((t) => t.kind === "unused");
    // 4 visible (groceries, gifts, shopping, other): only one may go.
    expect(unused?.kind === "unused" && unused.options.length).toBe(1);
  });

  it("suggests splitting a catch-all over a quarter of spending, with its biggest shops", () => {
    const records = [...usual(), ...Array.from({ length: 12 }, (_, i) => rec("other", i % 3 ? "Amazon" : "amazon ", 30)), rec("other", "Once", 5)];
    const tip = findTips(input(records)).find((t) => t.kind === "catchAll");
    expect(tip).toMatchObject({ kind: "catchAll", key: "other", share: 0.38, count: 13 });
    expect(tip?.kind === "catchAll" && tip.shops).toEqual([{ match: "amazon", text: "Amazon", count: 12, total: 360 }, { match: "once", text: "Once", count: 1, total: 5 }]);
  });

  it("counts entries without a category as the fallback and ignores refunds for shares", () => {
    const records = [...usual(), ...Array.from({ length: 12 }, () => rec("", "Kiosk", 30)), rec("other", "Kiosk", -500)];
    expect(findTips(input(records)).find((t) => t.kind === "catchAll")).toMatchObject({ key: "other" });
  });

  it("needs enough entries before it talks about shares", () => {
    const records = Array.from({ length: 8 }, () => rec("other", "Amazon", 30));
    expect(findTips(input(records)).some((t) => t.kind === "catchAll")).toBe(false);
  });

  it("suggests a category for a shop that keeps landing in Other", () => {
    const records = [...usual(), ...Array.from({ length: 5 }, () => rec("other", "Ichiran", 12)), ...Array.from({ length: 3 }, () => rec("other", "Rare", 12))];
    const shops = findTips(input(records)).filter((t) => t.kind === "shop");
    expect(shops).toEqual([{ id: "shop:ichiran", kind: "shop", key: "other", label: "Other", shop: { match: "ichiran", text: "Ichiran", count: 5, total: 60 } }]);
  });

  it("leaves shops to the entry-by-entry sort when Other itself is offered for sorting, and skips ones turned down", () => {
    const big = [...usual(), ...Array.from({ length: 12 }, () => rec("other", "Amazon", 30))];
    expect(findTips(input(big)).some((t) => t.kind === "shop")).toBe(false);
    const small = [...usual(), ...Array.from({ length: 5 }, () => rec("other", "Ichiran", 12))];
    expect(findTips(input(small, { dismissed: new Set(["shop:ichiran"]) })).some((t) => t.kind === "shop")).toBe(false);
  });

  it("leaves out records outside the 90 days", () => {
    const records = [...usual(), ...Array.from({ length: 5 }, () => rec("other", "Ichiran", 12, "2026-08-01"))];
    expect(findTips(input(records)).some((t) => t.kind === "shop")).toBe(false);
  });
});

describe("once a month", () => {
  const records = [...usual(), ...Array.from({ length: 5 }, () => rec("other", "Ichiran", 12))];
  const tips = findTips(input(records));

  it("shows everything until the user deals with the card this month", () => {
    expect(tipsToShow(tips, undefined, TODAY)).toEqual(tips);
    expect(tipsToShow(tips, { month: "2026-11", ids: [] }, TODAY)).toEqual(tips);
  });

  it("after the first action, keeps only what was on offer then and isn't handled", () => {
    const state = nextTipsState(undefined, TODAY, tips, { handled: ["shop:ichiran"] });
    expect(state.month).toBe("2026-12");
    expect(state.dismissed).toEqual({ "shop:ichiran": "2026-12" });
    const more = [...tips, { id: "shop:new", kind: "shop" as const, key: "other", label: "Other", shop: { match: "new", text: "New", count: 4, total: 1 } }];
    const shown = tipsToShow(more, state, TODAY);
    expect(shown.map((t) => t.id)).toEqual(["unused"]);
  });

  it("hides a part of the unused list once those are handled", () => {
    const state = nextTipsState(undefined, TODAY, tips, { handled: ["unused:education"] });
    const unused = tipsToShow(tips, state, TODAY).find((t) => t.kind === "unused");
    expect(unused?.kind === "unused" && unused.options.map((o) => o.key)).not.toContain("education");
  });

  it("Not now clears the card until next month", () => {
    const state = nextTipsState(undefined, TODAY, tips, { later: true });
    expect(tipsToShow(tips, state, TODAY)).toEqual([]);
    expect(tipsToShow(tips, state, "2027-01-02")).toEqual(tips);
  });

  it("lets a dismissal lapse after six months", () => {
    const state = { dismissed: { "shop:ichiran": "2026-06", "unused:gifts": "2026-07" } };
    expect([...activeDismissals(state, TODAY)]).toEqual(["unused:gifts"]);
  });
});
