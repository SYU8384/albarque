import { NextRequest, NextResponse } from "next/server";
import type { BulkEmailMessageAction, BulkEmailMessageQuerySelection, MailStatus } from "@/lib/types";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { applyBulkEmailMessageAction } from "@/lib/server/email-commands";
import { normalizeInboxQuery, normalizeMailStatuses, normalizeTokens } from "@/lib/inbox-query";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { validSnoozeUntil } from "@/lib/snooze";

export const runtime = "nodejs";

const bulkActions = new Set<BulkEmailMessageAction>([
  "add_category",
  "remove_category",
  "mark_read",
  "mark_unread",
  "move_suggestions",
  "move_important",
  "move_waiting",
  "move_fyi",
  "move_done",
  "mark_spam",
  "delete",
  "flag",
  "unflag",
  "pin",
  "unpin",
  "snooze",
  "unsnooze",
  "mute",
  "unmute"
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = (await request.json().catch(() => ({}))) as {
    messageIds?: unknown;
    selection?: unknown;
    action?: BulkEmailMessageAction;
    confirmed?: boolean;
    until?: unknown;
    labelId?: unknown;
  };

  if (!payload.action || !bulkActions.has(payload.action)) {
    return NextResponse.json({ error: "Unsupported bulk email action." }, { status: 400 });
  }
  const selection = parseQuerySelection(payload.selection);
  if (payload.selection !== undefined && !selection) {
    return NextResponse.json({ error: "Invalid bulk query selection." }, { status: 400 });
  }
  if (!selection && !Array.isArray(payload.messageIds)) {
    return NextResponse.json({ error: "Bulk actions require messageIds or a query selection." }, { status: 400 });
  }
  if ((payload.action === "mark_spam" || payload.action === "delete") && payload.confirmed !== true) {
    return NextResponse.json({ error: "This bulk action requires confirmation." }, { status: 400 });
  }

  const until = payload.action === "snooze" ? validSnoozeUntil(payload.until) : undefined;
  if (until === null) {
    return NextResponse.json({ error: "Choose a snooze time within the next year." }, { status: 400 });
  }

  const categoryAction = payload.action === "add_category" || payload.action === "remove_category";
  const labelId = categoryAction && typeof payload.labelId === "string" ? payload.labelId.trim() : "";
  if (categoryAction && !labelId) {
    return NextResponse.json({ error: "Choose a category." }, { status: 400 });
  }

  if (selection) {
    if (payload.action !== "mark_read" && payload.action !== "mark_unread") {
      return NextResponse.json({ error: "All-matching selection supports Read and Unread only." }, { status: 400 });
    }
    return NextResponse.json(await applyBulkEmailMessageAction(user.id, { action: payload.action, selection }));
  }
  return NextResponse.json(await applyBulkEmailMessageAction(user.id, {
    action: payload.action,
    messageIds: (payload.messageIds as unknown[]).filter((id): id is string => typeof id === "string"),
    ...(until ? { until } : {}),
    ...(labelId ? { labelId } : {})
  }));
}, { mappers: [emailApiErrorResponse] });

function parseQuerySelection(value: unknown): BulkEmailMessageQuerySelection | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { mode?: unknown; query?: { accountId?: unknown; conversations?: unknown; includeOutgoing?: unknown; accountIds?: unknown; workflows?: unknown; view?: unknown; priority?: unknown; flag?: unknown; flagged?: unknown; unread?: unknown; category?: unknown; q?: unknown }; excludedMessageIds?: unknown };
  const query = candidate.query;
  if (candidate.mode !== "query" || !query || typeof query !== "object") return null;
  const canonicalWorkflows = normalizeMailStatuses(query.workflows);
  if (!canonicalWorkflows) return null;
  let categoriesRaw: unknown = query.category;
  if (typeof categoriesRaw === "string") {
    categoriesRaw = categoriesRaw.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  if (!Array.isArray(categoriesRaw) || typeof query.q !== "string" || !Array.isArray(candidate.excludedMessageIds)) return null;
  const categories = normalizeTokens(categoriesRaw as unknown[]);
  const legacyCategoryWorkflows = normalizeMailStatuses(
    categories.filter((entry) => entry.startsWith("q:")).map((entry) => entry.slice(2))
  );
  if (!legacyCategoryWorkflows) return null;
  const legacyView = query.view === undefined ? [] : normalizeMailStatuses([query.view]);
  if (!legacyView) return null;
  const customCategories = categories.filter((entry) => !entry.startsWith("q:"));
  const canonicalQuery = normalizeInboxQuery({
    conversations: query.conversations === true,
    includeOutgoing: query.includeOutgoing === true,
    accountId: query.accountId as string | undefined,
    accountIds: query.accountIds as string[] | undefined,
    workflows: Array.from(new Set([...canonicalWorkflows, ...legacyView, ...legacyCategoryWorkflows])),
    category: customCategories,
    priority: query.priority as "all" | "high" | "medium" | "low",
    flag: query.flag as "all" | "risk" | "deadline" | "security" | "vip",
    flagged: query.flagged === true,
    unread: query.unread === true,
    q: typeof query.q === "string" ? query.q : "",
    sort: "newest"
  });
  if (!canonicalQuery) return null;
  const excludedMessageIds = candidate.excludedMessageIds
    .filter((id): id is string => typeof id === "string")
    .map((id) => id.trim());
  if (excludedMessageIds.length !== candidate.excludedMessageIds.length || excludedMessageIds.length > 1000 || excludedMessageIds.some((id) => !uuidPattern.test(id))) return null;
  return {
    mode: "query",
    query: {
      ...(canonicalQuery.accountId ? { accountId: canonicalQuery.accountId } : {}),
      ...(canonicalQuery.accountIds ? { accountIds: canonicalQuery.accountIds } : {}),
      ...(canonicalQuery.conversations ? { conversations: true } : {}),
      ...(canonicalQuery.includeOutgoing ? { includeOutgoing: true } : {}),
      workflows: canonicalQuery.workflows,
      priority: canonicalQuery.priority,
      flag: canonicalQuery.flag,
      flagged: canonicalQuery.flagged,
      unread: canonicalQuery.unread,
      category: canonicalQuery.category,
      q: canonicalQuery.q
    },
    excludedMessageIds: Array.from(new Set(excludedMessageIds))
  };
}
