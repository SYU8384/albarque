import type { CanonicalMemoryEntry } from "./types";

/** Full content, Unicode preserving, rather than a lossy prefix hash. */
export function memoryContentKey(body: string) {
  return body.normalize("NFKC").toLocaleLowerCase("und").replace(/\s+/gu, " ").trim();
}

export type MemoryReconciliationPlan = {
  kind: "covered" | "merge" | "update" | "conflict";
  suggestionIds: string[];
  targetIds: string[];
  title: string;
  bodyMd: string;
  reason: string;
};

export function validateMemoryReconciliationPlan(
  value: unknown,
  entries: CanonicalMemoryEntry[],
): MemoryReconciliationPlan | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (!["covered", "merge", "update", "conflict"].includes(String(p.kind))) return null;
  if (!Array.isArray(p.suggestionIds) || !Array.isArray(p.targetIds)) return null;
  if (!p.suggestionIds.length || p.suggestionIds.length > 20 || p.targetIds.length > 20) return null;
  const ids = [...p.suggestionIds, ...p.targetIds];
  if (ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) return null;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  if (p.suggestionIds.some((id) => byId.get(id)?.status !== "suggested")) return null;
  if (p.targetIds.some((id) => byId.get(id)?.status !== "active")) return null;
  if (p.kind !== "conflict" && p.suggestionIds.some((id) => byId.get(id)?.reconciliation?.kind === "conflict")) return null;
  if (p.kind === "covered" && !p.targetIds.length && p.suggestionIds.length < 2) return null;
  if (p.kind === "merge" && (p.targetIds.length || p.suggestionIds.length < 2)) return null;
  if (p.kind === "update" && !p.targetIds.length) return null;
  if (p.kind === "conflict" && !p.targetIds.length && p.suggestionIds.length < 2) {
    const existing = byId.get(p.suggestionIds[0]);
    if (existing?.reconciliation?.kind !== "conflict" || p.title !== existing.topicTitle || p.bodyMd !== existing.bodyMd) return null;
  }
  for (const [key, max] of [["title", 120], ["bodyMd", 1200], ["reason", 1200]] as const) {
    if (typeof p[key] !== "string" || !p[key].trim() || p[key].length > max) return null;
  }
  if (/(api[_ -]?key|password|private[_ -]?key|service[_ -]?role|access[_ -]?token|refresh[_ -]?token|sk-[\w-]{8,})/i.test(String(p.bodyMd))) return null;
  const inheritedTargets = p.suggestionIds.flatMap((id) => byId.get(id)?.reconciliation?.targets ?? []);
  const targetIds = p.targetIds;
  if (inheritedTargets.some((target) => !targetIds.includes(target.id))) return null;
  return p as MemoryReconciliationPlan;
}

/** Conservative veto only: known different purposes cannot become one broad topic. */
export function hasDistinctMemoryPurposes(plan: Pick<MemoryReconciliationPlan, "suggestionIds" | "targetIds">, entries: CanonicalMemoryEntry[]) {
  const purposes = new Set<string>();
  const ids = new Set([...plan.suggestionIds, ...plan.targetIds]);
  for (const entry of entries.filter(e => ids.has(e.id))) {
    if (/^(user profile|operating rules|tools & connections|routines)$/i.test(entry.topicTitle?.trim() ?? "")) continue;
    const text = `${entry.topicTitle ?? ""}\n${entry.bodyMd}`.normalize("NFKC").toLowerCase();
    let purpose: string | undefined;
    if (/people.?s daily|人民日報|人民日报/.test(text)) purpose = "people_daily_project";
    else if (/\bqca\b|qualitative comparative analysis/.test(text)) purpose = "qca_project";
    else if (/published|tandfonline|doi\/|doi\s/.test(text)) purpose = "publication";
    else if (/\bta\b|teaching assistant|ta業務/.test(text)) purpose = "teaching_assignment";
    else if (/research lab|\blab\b|研究室/.test(text) && !/seminar|ゼミ|joint sessions/.test((entry.topicTitle ?? "").toLowerCase())) purpose = "research_group";
    else if (/sub[- ]?advis[oe]r|doctoral supervisor|dissertation supervisor|副指導|指導教員/.test(text)) purpose = "academic_advising";
    else if (/seminar|ゼミ|joint sessions/.test(text)) purpose = "seminar_participation";
    else if (/affiliation|enroll|doctoral program|graduate school|phd field|myhollin|gsps/.test(text)) purpose = "academic_affiliation";
    if (purpose) purposes.add(purpose);
  }
  return purposes.size > 1;
}