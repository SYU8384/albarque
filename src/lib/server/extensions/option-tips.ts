/**
 * The monthly card of category suggestions (an `optionTips` block): what it shows and what its
 * buttons do. Counting only; no AI and nothing leaves this computer.
 */
import type { ViewBlock } from "@/lib/extensions/manifest";
import { addDays, matchesWhere, matchText, type RecordData } from "@/lib/extensions/records";
import { activeDismissals, findTips, nextTipsState, shopId, tipIds, tipsToShow, TIP_DAYS, unusedId, type OptionTip, type TipOption } from "@/lib/extensions/option-tips";
import type { ExtensionContext } from "./runtime";
import { ExtensionError, RECORD_READ_LIMIT, saveTips } from "./store";
import { applySort, sortCatchAll } from "./category-sort";

export type TipsBlock = Extract<ViewBlock, { type: "optionTips" }>;
export type ResolvedTips = { type: "optionTips"; label: string; unit?: string; tips: OptionTip[]; choices: { key: string; label: string }[] };

type Text = (value: { en: string } & Record<string, string | undefined>) => string;

/** The first optionTips block of the manifest's views: the card's buttons act on that one. */
export function tipsBlockOf(context: ExtensionContext): TipsBlock | undefined {
  for (const view of context.manifest.views) {
    for (const block of view.blocks) if (block.type === "optionTips") return block;
  }
  return undefined;
}

/** Filters the store can apply in the query; the rest are checked here. */
const pushable = (where: TipsBlock["where"]) => where?.filter((f) => f.set === true || (f.set === undefined && (f.is || f.not?.length)));

async function options(context: ExtensionContext, block: TipsBlock, label: (key: string) => string): Promise<TipOption[]> {
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  const base = context.records.base.collections.find((c) => c.id === block.collection)!.fields.find((f) => f.name === block.field)!;
  const stored = new Map((await context.records.list(field.custom!.collection, { limit: 200 })).map((r) => [String(r.data.key), r]));
  const hidden = new Set(field.hiddenOptions ?? []);
  return (field.options ?? []).map((key) => {
    const builtIn = Boolean(base.options?.includes(key));
    return { key, label: label(key), hidden: hidden.has(key), builtIn, ...(!builtIn && stored.get(key) ? { addedAt: stored.get(key)!.createdAt } : {}) };
  });
}

/** Every suggestion that applies now, before the monthly limit. */
export async function currentTips(context: ExtensionContext, block: TipsBlock, label: (key: string) => string) {
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  const where = pushable(block.where);
  const keep = (data: RecordData) => !block.where?.length || matchesWhere(data, block.where);
  const recent = (await context.records.list(block.collection, { from: addDays(context.today, -(TIP_DAYS - 1)), to: context.today, where })).filter((r) => keep(r.data));
  const oldest = (await context.records.list(block.collection, { oldestFirst: true, limit: 1, where })).find((r) => keep(r.data));
  const dateField = context.records.collection(block.collection).dateField!;
  const limited = new Set<string>();
  if (block.limits) {
    for (const r of await context.records.list(block.limits.collection, { limit: 200 })) {
      const key = r.data[block.limits.key], v = r.data[block.limits.field];
      if (typeof key === "string" && typeof v === "number" && v > 0) limited.add(key);
    }
  }
  const opts = await options(context, block, label);
  const tips = findTips({
    options: opts,
    records: recent.map((r) => ({
      key: typeof r.data[block.field] === "string" ? String(r.data[block.field]) : "",
      amount: typeof r.data[block.amount] === "number" ? Number(r.data[block.amount]) : 0,
      text: typeof r.data[block.text] === "string" ? String(r.data[block.text]) : "",
      date: String(r.data[dateField] ?? "").slice(0, 10),
    })),
    today: context.today,
    oldest: oldest ? String(oldest.data[dateField] ?? "").slice(0, 10) || null : null,
    fallback: field.custom?.fallback,
    catchAll: block.catchAll ?? [],
    limited,
    dismissed: activeDismissals(context.install.settings.tips, context.today),
  });
  return { tips, options: opts };
}

export async function resolveTips(context: ExtensionContext, block: TipsBlock, text: Text, unit: string | undefined): Promise<ResolvedTips | null> {
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  const label = (key: string) => (field.optionLabels?.[key] ? text(field.optionLabels[key]) : key);
  const { tips, options: opts } = await currentTips(context, block, label);
  const shown = tipsToShow(tips, context.install.settings.tips, context.today);
  if (!shown.length) return null;
  return { type: "optionTips", label: text(block.label), ...(unit ? { unit } : {}), tips: shown, choices: opts.filter((o) => !o.hidden).map((o) => ({ key: o.key, label: o.label })) };
}

export type TipAction =
  | { action: "hide"; keys: string[] }
  | { action: "move"; from: string; shop: string; to?: string; name?: string }
  | { action: "sort"; key: string }
  | { action: "apply"; key: string; changes: { id: string; to: string }[] }
  | { action: "keep"; ids: string[] }
  | { action: "later" };

/** Act on the card: hide unused options, move a shop's entries, sort a catch-all with the AI, keep things as they are, or put it off to next month. */
export async function actOnTips(context: ExtensionContext, input: TipAction) {
  const block = tipsBlockOf(context);
  if (!block) throw new ExtensionError("not_found");
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  const store = field.custom!.collection;
  const { tips, options: opts } = await currentTips(context, block, (key) => key);
  const shown = tipsToShow(tips, context.install.settings.tips, context.today);
  const save = (handled: string[], later = false) => saveTips(context.records.userId, context.manifest.id,
    (current) => nextTipsState(current, context.today, shown, { handled, later }), context.records.db);

  if (input.action === "later") { await save([], true); return { ok: true }; }
  if (input.action === "sort" || input.action === "apply") {
    // Only a catch-all on offer can be sorted.
    if (!shown.some((t) => t.kind === "catchAll" && t.key === input.key)) throw new ExtensionError("invalid", ["that suggestion is no longer offered"]);
    return input.action === "sort" ? sortCatchAll(context, block, input.key) : applySort(context, block, input.key, input.changes);
  }
  if (input.action === "keep") {
    const offered = new Set(shown.flatMap(tipIds));
    await save(input.ids.filter((id) => offered.has(id)));
    return { ok: true };
  }
  if (input.action === "hide") {
    const offered = new Set(shown.flatMap((t) => (t.kind === "unused" ? t.options.map((o) => o.key) : [])));
    const keys = [...new Set(input.keys)].filter((k) => offered.has(k));
    if (!keys.length) throw new ExtensionError("invalid", ["nothing to hide"]);
    const stored = new Map((await context.records.list(store, { limit: 200 })).map((r) => [String(r.data.key), r.data]));
    for (const key of keys) {
      const own = stored.get(key);
      await context.records.insert(store, { key, name: typeof own?.name === "string" ? own.name : "", hidden: true });
    }
    await save(keys.map(unusedId));
    return { hidden: keys.length };
  }
  // move: a frequent shop's entries from the fallback into another option, or into a new one named after it.
  const tip = shown.find((t) => t.kind === "shop" && t.key === input.from && t.shop.match === input.shop);
  if (!tip) throw new ExtensionError("invalid", ["that suggestion is no longer offered"]);
  let to = input.to;
  if (typeof input.name === "string" && input.name.trim()) {
    const created = await context.records.insert(store, { name: input.name.trim().slice(0, 40) });
    // Saving an option reloads the option list, so the new key is valid for the moves below.
    to = String(created.data.key);
  } else if (!to || !opts.some((o) => o.key === to && !o.hidden)) {
    throw new ExtensionError("invalid", ["choose a category"]);
  }
  if (to === input.from) throw new ExtensionError("invalid", ["choose another category"]);
  const fallback = field.custom?.fallback;
  const entries = (await context.records.list(block.collection, { match: { field: block.field, values: [input.from] }, limit: RECORD_READ_LIMIT }))
    .filter((r) => matchText(r.data[block.text]) === input.shop);
  // Entries with no category count as the fallback; they move too when that is the one being split.
  const unset = input.from === fallback
    ? (await context.records.list(block.collection, { limit: RECORD_READ_LIMIT })).filter((r) => !r.data[block.field] && matchText(r.data[block.text]) === input.shop)
    : [];
  let moved = 0;
  for (const r of [...entries, ...unset]) {
    // The first change is remembered for the shop, so its next card email lands in the new place.
    await context.records.update(block.collection, r.id, { [block.field]: to }, { learn: moved === 0 });
    moved++;
  }
  await save([shopId(input.shop)]);
  return { moved, to };
}
