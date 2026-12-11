/**
 * The same purchase from two places (a card alert and a statement line, a receipt and the card
 * email, an order email and the card charge): how it is recognised and what the kept entry gains.
 */
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import { matchText, type RecordData } from "@/lib/extensions/records";
import type { StoredRecord } from "./store";

/**
 * The index of a kept record that `data` repeats (see ExtensionMail.dedupe), or -1.
 * Records in `used` already absorbed a duplicate and match nothing else.
 */
export function findDuplicate(manifest: ExtensionManifest, data: RecordData, existing: { data: RecordData; source: Record<string, unknown> | null }[], sourceId: string, used: Set<number> = new Set()) {
  const rule = manifest.mail?.dedupe;
  const dateField = manifest.collections.find((c) => c.id === manifest.mail?.into)?.dateField;
  if (!rule || !dateField) return -1;
  const amount = data[rule.amount], date = data[dateField];
  if (typeof amount !== "number" || typeof date !== "string") return -1;
  const text = matchText(data[rule.text]);
  // Income and a purchase of the same amount at the same place are different transactions.
  const kinded = manifest.collections.find((c) => c.id === manifest.mail?.into)?.fields.some((f) => f.name === "kind");
  const kindOf = (d: RecordData) => (typeof d.kind === "string" && d.kind ? d.kind : "spend");
  const day = Date.parse(`${date}T00:00:00Z`);
  return existing.findIndex((r, i) => {
    if (used.has(i) || r.source?.sourceId === sourceId) return false;
    if (rule.kind && data[rule.kind] != null && data[rule.kind] === r.data[rule.kind]) return false;
    if (kinded && kindOf(data) !== kindOf(r.data)) return false;
    // A shared cost keeps its own share as the amount; the card charged what was paid in total.
    const paid = manifest.split ? r.data[manifest.split.paid] : undefined;
    const same = (v: unknown) => typeof v === "number" && Math.abs(v - amount) <= 0.005;
    const otherDate = r.data[dateField];
    if (!(typeof paid === "number" ? same(paid) : same(r.data[rule.amount])) || typeof otherDate !== "string") return false;
    if (Math.abs(Date.parse(`${otherDate}T00:00:00Z`) - day) > rule.days * 86_400_000) return false;
    const otherText = matchText(r.data[rule.text]);
    if (!text || !otherText) return true;
    const n = Math.min(4, text.length, otherText.length);
    return text.slice(0, n) === otherText.slice(0, n) || text.includes(otherText) || otherText.includes(text);
  });
}

const empty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim());

/**
 * What a kept record gains from a repeat of it (see ExtensionMail.dedupe merge and detail): the
 * fields it lacks, and, when only the repeat says what was bought, the fields chosen knowing that.
 * An empty object when there is nothing to add.
 */
export function mergePatch(manifest: ExtensionManifest, kept: RecordData, repeat: RecordData): RecordData {
  const rule = manifest.mail?.dedupe;
  const patch: RecordData = {};
  if (!rule) return patch;
  for (const name of rule.merge ?? []) if (empty(kept[name]) && !empty(repeat[name])) patch[name] = repeat[name];
  const detail = rule.detail;
  if (detail && empty(kept[detail.field]) && !empty(repeat[detail.field])) {
    for (const name of detail.take) if (!empty(repeat[name]) && repeat[name] !== kept[name]) patch[name] = repeat[name];
  }
  return patch;
}

/**
 * A kept record that may be the same purchase under another name: same amount, dates at most a
 * day apart, both named, kinds alike. Albarque doesn't merge these on its own; Alba asks.
 */
export function findLookalike(manifest: ExtensionManifest, data: RecordData, existing: StoredRecord[]) {
  const rule = manifest.mail?.dedupe;
  const dateField = manifest.collections.find((c) => c.id === manifest.mail?.into)?.dateField;
  if (!rule || !dateField) return undefined;
  const amount = data[rule.amount], date = data[dateField];
  if (typeof amount !== "number" || typeof date !== "string" || !matchText(data[rule.text])) return undefined;
  const kindOf = (d: RecordData) => (typeof d.kind === "string" && d.kind ? d.kind : "spend");
  const day = Date.parse(`${date}T00:00:00Z`);
  return existing.find((r) => {
    const v = r.data[rule.amount], d = r.data[dateField];
    return typeof v === "number" && Math.abs(v - amount) <= 0.005 && typeof d === "string" && Math.abs(Date.parse(`${d}T00:00:00Z`) - day) <= 86_400_000
      && Boolean(matchText(r.data[rule.text])) && kindOf(r.data) === kindOf(data) && (!rule.kind || data[rule.kind] == null || data[rule.kind] !== r.data[rule.kind]);
  });
}

