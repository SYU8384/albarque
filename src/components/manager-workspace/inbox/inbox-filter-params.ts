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
 * The selection the plain Inbox runs with: while nothing is picked and nothing is searched, the
 * mail statuses and categories left out of the Inbox (keys "status:fyi", "category:<slug>") are
 * excluded. Any pick or search shows them again.
 */
export function withInboxLeaveOuts(statuses: string[], categories: string[], leftOut: ReadonlySet<string>, searching = false) {
  if (searching || statuses.length || categories.length || !leftOut.size) return { statuses, categories };
  const keys = Array.from(leftOut).sort();
  const statusTokens = keys.filter(key => key.startsWith("status:")).map(key => key.slice(7))
    .filter(status => visibleMailStatuses.some(visible => visible === status)).map(status => "!" + status);
  // Leaving out every status would leave an empty Inbox; that is never what was meant.
  const leftStatuses = statusTokens.length >= visibleMailStatuses.length ? [] : statusTokens;
  const leftCategories = keys.filter(key => key.startsWith("category:")).map(key => "!" + key.slice(9))
    .filter(token => token.length > 1).slice(0, MAX_INBOX_CATEGORIES);
  return { statuses: leftStatuses, categories: leftCategories };
}
