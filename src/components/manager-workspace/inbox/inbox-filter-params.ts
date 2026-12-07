import { resolveInboxCategorySelection, resolveInboxStatusSelection, type InboxQuery } from "@/lib/inbox-query";
import type { EmailTriageFlag, EmailTriagePriority, InboxSort, MailStatus } from "@/lib/types";

export function cycleInboxChip(selections: string[], value: string) {
  if (selections.includes(value)) return selections.map(entry => entry === value ? "!" + value : entry);
  if (selections.includes("!" + value)) return selections.filter(entry => entry !== "!" + value);
  return [...selections, value];
}

export function inboxQueryForChipSelections(query: InboxQuery, statuses: string[], categories: string[]): InboxQuery {
  const workflows = resolveInboxStatusSelection(statuses);
  return { ...query, workflows, category: resolveInboxCategorySelection(workflows, categories) };
}

function parseInboxView(value: string | null): MailStatus | undefined {
  if (value === "waiting") return "fyi";
  return value === "suggestions" ||
    value === "important" ||
    value === "fyi" ||
    value === "done" ||
    value === "spam" ||
    value === "trash"
    ? value
    : undefined;
}

type InboxFilterSearchParams = {
  get: (key: string) => string | null;
  getAll: (key: string) => string[];
};

export function parseInboxFilterParams(searchParams: InboxFilterSearchParams) {
  const categoryValues = searchParams.getAll("category");
  const rawCategories =
    categoryValues.length > 0
      ? categoryValues
      : [searchParams.get("label") ?? ""];
  const categories = Array.from(
    new Set(
      rawCategories
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter((value) => Boolean(value) && !value.startsWith("q:")),
    ),
  );
  const workflowValues = [
    ...searchParams.getAll("workflow").flatMap((value) => value.split(",")),
    ...(searchParams.get("view") ? [searchParams.get("view") as string] : []),
    ...rawCategories
      .flatMap((value) => value.split(","))
      .filter((value) => value.trim().startsWith("q:"))
      .map((value) => value.trim().slice(2)),
  ];
  const workflows = Array.from(
    new Set(
      workflowValues
        .map((value) => parseInboxView(value.trim()))
        .filter((value): value is MailStatus => Boolean(value)),
    ),
  );
  return { workflows, categories };
}

export function splitPersistedInboxFilters(filters: string[]) {
  const workflows = Array.from(
    new Set(
      filters
        .filter((value) => value.startsWith("q:"))
        .map((value) => parseInboxView(value.slice(2)))
        .filter((value): value is MailStatus => Boolean(value)),
    ),
  );
  const categories = Array.from(
    new Set(filters.filter((value) => !value.startsWith("q:"))),
  );
  return { workflows, categories };
}

export function parseInboxPriority(
  value: string | null,
): EmailTriagePriority | undefined {
  return value === "high" || value === "medium" || value === "low"
    ? value
    : undefined;
}

export function parseInboxFlag(value: string | null): EmailTriageFlag | undefined {
  return value === "risk" ||
    value === "deadline" ||
    value === "security" ||
    value === "vip"
    ? value
    : undefined;
}

export function parseInboxSort(value: string | null): InboxSort | undefined {
  return value === "priority" || value === "newest" ? value : undefined;
}
