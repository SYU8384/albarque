import { MAX_INBOX_CATEGORIES, resolveInboxCategorySelection, resolveInboxStatusSelection, visibleMailStatuses, type InboxQuery } from "@/lib/inbox-query";

export function cycleInboxChip(selections: string[], value: string) {
  if (selections.includes(value)) return selections.map(entry => entry === value ? "!" + value : entry);
  if (selections.includes("!" + value)) return selections.filter(entry => entry !== "!" + value);
  return [...selections, value];
}

export function inboxQueryForChipSelections(query: InboxQuery, statuses: string[], categories: string[]): InboxQuery {
  const workflows = resolveInboxStatusSelection(statuses);
  return { ...query, workflows, category: resolveInboxCategorySelection(workflows, categories) };
}

/**
 * The selection the Inbox runs with. Mail statuses left out of the Inbox (keys "status:fyi") are
 * excluded while nothing is picked. Hidden categories (keys "category:<slug>") are excluded from
 * every selection that doesn't name them, so their mail stays out until the category itself is
 * picked. A search shows everything.
 */
export function withInboxLeaveOuts(statuses: string[], categories: string[], leftOut: ReadonlySet<string>, searching = false) {
  if (searching || !leftOut.size) return { statuses, categories };
  const keys = Array.from(leftOut).sort();
  const nothingPicked = !statuses.length && !categories.length;
  const statusTokens = nothingPicked ? keys.filter(key => key.startsWith("status:")).map(key => key.slice(7))
    .filter(status => visibleMailStatuses.some(visible => visible === status)).map(status => "!" + status) : [];
  // Leaving out every status would leave an empty Inbox; that is never what was meant.
  const leftStatuses = statusTokens.length >= visibleMailStatuses.length ? statuses : statusTokens.length ? statusTokens : statuses;
  const named = new Set(categories.map(entry => entry.replace(/^!/, "")));
  const hiddenCategories = keys.filter(key => key.startsWith("category:")).map(key => key.slice(9))
    .filter(slug => slug.length > 0 && !named.has(slug)).map(slug => "!" + slug);
  return { statuses: leftStatuses, categories: [...categories, ...hiddenCategories].slice(0, Math.max(categories.length, MAX_INBOX_CATEGORIES)) };
}
