import type { EmailLabelSummary, EmailTriageFlag, EmailTriagePriority, InboxSort, MailStatus } from "@/lib/types";
import { decodeEmailSearch, encodeEmailSearch } from "./email-search";

export type InboxQuery = {
  accountId?: string;
  accountIds?: string[];
  workflows: MailStatus[];
  category: string[];
  flag: EmailTriageFlag | "all";
  flagged: boolean;
  unread: boolean;
  priority: EmailTriagePriority | "all";
  q: string;
  sort: InboxSort;
  includeOutgoing?: boolean;
  conversations?: boolean;
  /** The Snoozed view: only conversations that are snoozed now. */
  snoozed?: boolean;
  /** The Muted view: only muted conversations, archived or not. */
  muted?: boolean;
};

export type SavedInboxQuery = InboxQuery & {
  // Older saved searches only contain the effective workflows.
  statusSelection?: string[];
};

export const inboxNeedsActionWorkflow = "suggestions";
export const inboxNeedsActionHref = `/inbox?workflow=${inboxNeedsActionWorkflow}`;

export const regularMailStatuses: MailStatus[] = ["suggestions", "important", "waiting", "fyi", "done"];

export const visibleMailStatuses = regularMailStatuses.filter(status => status !== "waiting");

export function visibleInboxSelection(selection: string[]): string[] {
  // An explicit FYI selection wins when an older filter selected the two queues differently.
  const hasFyi = selection.includes("fyi") || selection.includes("!fyi");
  return [...new Set(selection.flatMap(token => {
    if (token === "waiting" || token === "!waiting") return hasFyi ? [] : [token.replace("waiting", "fyi")];
    return [token];
  }))];
}

export function resolveInboxStatusSelection(selection: string[]): MailStatus[] {
  const folder = selection.find((value) => value === "spam" || value === "trash");
  if (folder === "spam" || folder === "trash") return [folder];
  const normalized = visibleInboxSelection(selection);
  const included = visibleMailStatuses.filter(status => normalized.includes(status));
  const visible = (included.length ? included : visibleMailStatuses).filter(status => !normalized.includes("!" + status));
  return visible.length === visibleMailStatuses.length ? regularMailStatuses : visible;
}

export function storedInboxWorkflows(workflows: MailStatus[] = []): MailStatus[] {
  return [...new Set(workflows.includes("fyi") ? [...workflows, "waiting" as const] : workflows)];
}

export function resolveInboxCategorySelection(workflows: MailStatus[], categories: string[]): string[] {
  if (workflows.includes("spam") || workflows.includes("trash")) return [];
  return workflows.length ? categories : [...categories, "!"];
}

const workflows = new Set<MailStatus>(["suggestions", "important", "waiting", "fyi", "done", "spam", "trash"]);
export const MAX_INBOX_CATEGORIES = 16;
const priorities = new Set<InboxQuery["priority"]>(["all", "high", "medium", "low"]);
const flags = new Set<InboxQuery["flag"]>(["all", "risk", "deadline", "security", "vip"]);

export function importLegacyInboxExclusions(categories: string[], labels: EmailLabelSummary[]) {
  const selected = new Set(categories.map(value => value.replace(/^!/, "")));
  const exclusions = labels
    .filter(label => label.kind === "custom" && label.status === "active" &&
      label.showInUnfilteredInbox === false && !selected.has(label.slug) && !selected.has(label.id))
    .map(label => "!" + label.slug);
  return [...categories, ...exclusions.slice(0, Math.max(0, MAX_INBOX_CATEGORIES - categories.length))];
}

export function conversationInboxCategoryTokens(categories: string[] = []) {
  // Private RPC token. It disables the legacy per-label default without adding a filter.
  return [...categories, "!!"];
}

export function normalizeInboxQuery(input: Partial<InboxQuery>): InboxQuery | null {
  const normalizedWorkflows = normalizeMailStatuses(input.workflows ?? []);
  if (!normalizedWorkflows || !priorities.has(input.priority ?? "all") || !flags.has(input.flag ?? "all")) return null;
  if (input.accountIds !== undefined && (!Array.isArray(input.accountIds) || input.accountIds.length > 100)) return null;
  if (input.accountId && input.accountIds?.length) return null;
  const accountIds = inboxAccountIds(input);
  if (accountIds.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))) return null;
  const category = normalizeTokens(input.category ?? []);
  const search = typeof (input.q ?? "") === "string" ? decodeEmailSearch(input.q ?? "") : null;
  if (!search) return null;
  const categorySelections = category.filter(entry => entry !== "!" || !input.conversations);
  if (categorySelections.some(entry => entry.replace(/^!/, "").length > 120) || categorySelections.length > MAX_INBOX_CATEGORIES) return null;
  return {
    ...inboxAccountScope(accountIds),
    workflows: normalizedWorkflows,
    category,
    priority: input.priority ?? "all",
    flag: input.flag ?? "all",
    flagged: input.flagged === true,
    unread: input.unread === true,
    q: search.structured ? encodeEmailSearch(search.spec) : search.spec.text,
    sort: input.sort === "priority" ? "priority" : "newest",
    ...(input.includeOutgoing ? { includeOutgoing: true } : {}),
    ...(input.conversations ? { conversations: true } : {}),
    ...(input.snoozed ? { snoozed: true } : {}),
    ...(input.muted ? { muted: true } : {})
  };
}

export function normalizeSavedInboxQuery(input: Partial<SavedInboxQuery>): SavedInboxQuery | null {
  const query = normalizeInboxQuery(input);
  if (!query) return null;
  if (input.statusSelection === undefined) return { ...query, workflows: [...new Set(query.workflows.map(status => status === "waiting" ? "fyi" : status))] };

  const selection = input.statusSelection;
  if (!Array.isArray(selection) || selection.length > regularMailStatuses.length ||
      !selection.every(token => typeof token === "string" &&
        regularMailStatuses.some(status => token === status || token === "!" + status))) return null;
  if (new Set(selection.map(token => token.replace(/^!/, ""))).size !== selection.length) return null;

  const effective = resolveInboxStatusSelection(selection);
  const legacyIncluded = regularMailStatuses.filter(status => selection.includes(status));
  const legacy = (legacyIncluded.length ? legacyIncluded : regularMailStatuses).filter(status => !selection.includes("!" + status));
  if (![effective, legacy].some(scope => scope.length === query.workflows.length && scope.every(status => query.workflows.includes(status)))) return null;
  return { ...query, workflows: effective, statusSelection: visibleInboxSelection(selection) };
}

export function normalizeMailStatuses(input: unknown): MailStatus[] | null {
  if (input === undefined) return [];
  const values = typeof input === "string" ? input.split(",") : input;
  if (!Array.isArray(values) || values.length > workflows.size) return null;
  const result = normalizeTokens(values).filter((value): value is MailStatus => workflows.has(value as MailStatus));
  return result.length === normalizeTokens(values).length ? result : null;
}

export function normalizeTokens(values: unknown[]): string[] {
  // Keep the caller's order for URL/request compatibility. Identity helpers
  // canonicalize separately, so equivalent selections still share a cache.
  return Array.from(new Set(values.flatMap((value) => typeof value === "string" ? value.split(",") : []).map((value) => value.trim()).filter(Boolean)));
}

export function inboxQueryKey(query: InboxQuery) {
  return [canonicalTokens(query.workflows).join(",") || "all-workflows", query.sort, query.priority, query.flag, query.flagged ? "flagged" : "all-markers", query.unread ? "unread" : "all-read-states", canonicalTokens(query.category).join(",") || "all", query.q, ...accountScopeKey(query), ...(query.conversations ? ["conversations"] : []), ...(query.snoozed ? ["snoozed"] : []), ...(query.muted ? ["muted"] : [])].join("|");
}

export function inboxCountScopeKey(userId: string, query: InboxQuery) {
  return [userId, query.priority, query.flag, query.flagged ? "flagged" : "all-markers", canonicalTokens(query.category).join(",") || "all", query.q, ...accountScopeKey(query), ...(query.conversations ? ["conversations"] : [])].join("|");
}

export function serializeInboxQuery(query: InboxQuery, includeCounts = true) {
  const params = new URLSearchParams({ inbox: "true", limit: "50" });
  query.workflows.forEach((workflow) => params.append("workflow", workflow));
  query.category.forEach((category) => params.append("category", category));
  if (query.sort !== "newest") params.set("sort", query.sort);
  if (query.priority !== "all") params.set("priority", query.priority);
  if (query.flag !== "all") params.set("flag", query.flag);
  if (query.flagged) params.set("flagged", "true");
  if (query.unread) params.set("unread", "true");
  if (query.q) params.set("q", query.q);
  inboxAccountIds(query).forEach(id => params.append("accountId", id));
  if (query.includeOutgoing) params.set("includeOutgoing", "true");
  if (query.conversations) params.set("conversations", "true");
  if (query.snoozed) params.set("snoozed", "true");
  if (query.muted) params.set("muted", "true");
  if (!includeCounts) params.set("includeCounts", "false");
  return params;
}

function canonicalTokens(values: string[]) {
  return [...values].sort();
}

export function inboxAccountIds(query: { accountId?: string; accountIds?: string[] }): string[] {
  return [...new Set(query.accountIds ?? (query.accountId ? [query.accountId] : []))].sort();
}

export function inboxAccountScope(ids: string[]): { accountId?: string; accountIds?: string[] } {
  const unique = [...new Set(ids)].sort();
  return unique.length === 1 ? { accountId: unique[0] } : unique.length ? { accountIds: unique } : {};
}

function accountScopeKey(query: { accountId?: string; accountIds?: string[] }) {
  const ids = inboxAccountIds(query);
  return ids.length ? [ids.join(",")] : [];
}
