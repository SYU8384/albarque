import { resolveInboxCategorySelection, resolveInboxStatusSelection, type InboxQuery } from "@/lib/inbox-query";

export function cycleInboxChip(selections: string[], value: string) {
  if (selections.includes(value)) return selections.map(entry => entry === value ? "!" + value : entry);
  if (selections.includes("!" + value)) return selections.filter(entry => entry !== "!" + value);
  return [...selections, value];
}

export function inboxQueryForChipSelections(query: InboxQuery, statuses: string[], categories: string[]): InboxQuery {
  const workflows = resolveInboxStatusSelection(statuses);
  return { ...query, workflows, category: resolveInboxCategorySelection(workflows, categories) };
}
