// NOTE: deliberately not migrated to withRouteAuth — this route measures auth
// duration for the Server-Timing header, which the wrapper does not expose.
// See PR #40 / route-envelope.ts.
import { NextRequest, NextResponse } from "next/server";
import type { EmailTriagePriority, InboxRecommendedAction, InboxSort, MailStatus } from "@/lib/types";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { listInboxMessagesWithTiming, listRoutedEmailMessages } from "@/lib/server/email-inbox-projection";
import { authApiErrorResponse, requireAuthenticatedUser } from "@/lib/server/supabase-server";
import { withEtag } from "@/lib/server/conditional-response";
import { inboxAccountScope, normalizeInboxQuery, normalizeMailStatuses } from "@/lib/inbox-query";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const totalStartedAt = performance.now();
  try {
    const authStartedAt = performance.now();
    const user = await requireAuthenticatedUser();
    const authDuration = performance.now() - authStartedAt;
    const search = request.nextUrl.searchParams;
    const view = parseInboxView(search.get("view"));
    if (search.has("view") && !view) {
      return NextResponse.json({ error: "Unsupported inbox view." }, { status: 400 });
    }
    const canonicalWorkflows = normalizeMailStatuses(search.getAll("workflow"));
    if (!canonicalWorkflows) {
      return NextResponse.json({ error: "Unsupported inbox workflow." }, { status: 400 });
    }
    const priority = search.get("priority");
    const rawLabelFilter = parseLabelFilter(search.getAll("category").length > 0 ? search.getAll("category") : [search.get("label") ?? ""].filter(Boolean));
    const legacyQueueWorkflows = normalizeMailStatuses(rawLabelFilter.filter((entry) => entry.startsWith("q:")).map((entry) => entry.slice(2)));
    if (!legacyQueueWorkflows) {
      return NextResponse.json({ error: "Unsupported inbox workflow." }, { status: 400 });
    }
    const workflows = Array.from(new Set([
      ...canonicalWorkflows,
      ...(view ? [view] : []),
      ...legacyQueueWorkflows
    ]));
    const labelFilter = rawLabelFilter.filter((entry) => !entry.startsWith("q:"));
    const canonicalQuery = normalizeInboxQuery({
      ...inboxAccountScope(search.getAll("accountId")),
      workflows,
      category: labelFilter,
      priority: priority === "high" || priority === "medium" || priority === "low" ? priority : "all",
      flag: (search.get("flag") ?? "all") as "all" | "risk" | "deadline" | "security" | "vip",
      flagged: search.get("flagged") === "true",
      unread: search.get("unread") === "true",
      q: search.get("q") ?? "",
      sort: parseInboxSort(search.get("sort")),
      includeOutgoing: search.get("includeOutgoing") === "true",
      ...(search.get("conversations") === "true" ? { conversations: true } : {})
    });
    if (!canonicalQuery) return NextResponse.json({ error: "Invalid inbox query." }, { status: 400 });
    const workQueueParam = search.get("work_queue");
    const workQueue = workQueueParam === "active" || workQueueParam === "deferred" || workQueueParam === "done"
      ? workQueueParam
      : undefined;
    const inboxRequest = search.get("inbox") === "true" || search.has("workflow") || search.has("view");
    if (inboxRequest) {
      const inboxStartedAt = performance.now();
      const inboxResult = await listInboxMessagesWithTiming(user.id, {
        workflows,
        ...inboxAccountScope(search.getAll("accountId")),
        action: parseInboxAction(search.get("action")),
        query: canonicalQuery.q || undefined,
        sort: parseInboxSort(search.get("sort")),
        cursor: search.get("cursor") ?? undefined,
        includeCounts: search.get("includeCounts") === "false" ? false : undefined,
        ...(search.get("includeMarkerPresence") === "false" ? { includeMarkerPresence: false } : {}),
        limit: parseInboxLimit(search.get("limit")),
        label: labelFilter,
        priority: canonicalQuery.priority === "all" ? undefined : canonicalQuery.priority,
        flag: canonicalQuery.flag === "all" ? undefined : canonicalQuery.flag,
        flagged: canonicalQuery.flagged,
        unread: canonicalQuery.unread,
        workQueue,
        includeOutgoing: search.get("includeOutgoing") === "true",
      ...(search.get("conversations") === "true" ? { conversations: true } : {}),
      ...(search.get("snoozed") === "true" ? { snoozed: true } : {}),
      ...(search.get("muted") === "true" ? { muted: true } : {})
      });
      return withEtag(request, timedJson(inboxResult.payload, authDuration, performance.now() - inboxStartedAt, performance.now() - totalStartedAt, inboxResult.timing));
    }

    const inboxStartedAt = performance.now();
    const payload = {
      messages: await listRoutedEmailMessages(user.id, {
        ...inboxAccountScope(search.getAll("accountId")),
        queue: search.get("queue") ?? undefined,
        priority: priority === "high" || priority === "medium" || priority === "low" ? priority : undefined,
        disposition: search.get("disposition") ?? undefined,
        label: labelFilter,
        flag: search.get("flag") ?? undefined,
        focus: search.get("focus") === "true",
        workQueue
      })
    };
    return withEtag(request, timedJson(payload, authDuration, performance.now() - inboxStartedAt, performance.now() - totalStartedAt));
  } catch (error) {
    const authResponse = authApiErrorResponse(error);
    if (authResponse) return NextResponse.json(authResponse.body, { status: authResponse.status });
    const response = emailApiErrorResponse(error);
    return NextResponse.json(response.body, { status: response.status });
  }
}

function timedJson(
  payload: unknown, authDuration: number, inboxDuration: number, totalDuration: number,
  timing?: { query: number; hydration: number; counts: number }
) {
  const response = NextResponse.json(payload);
  const duration = (value: number) => Math.max(0, Math.round(value * 10) / 10);
  const inboxBreakdown = timing
    ? `, inbox-query;dur=${duration(timing.query)}, inbox-hydration;dur=${duration(timing.hydration)}, inbox-counts;dur=${duration(timing.counts)}`
    : "";
  response.headers.set(
    "Server-Timing",
    `auth;dur=${duration(authDuration)}${inboxBreakdown}, inbox;dur=${duration(inboxDuration)}, total;dur=${duration(totalDuration)}`
  );
  return response;
}

function parseInboxView(value: string | null): MailStatus | undefined {
  return value === "suggestions" || value === "important" || value === "waiting" || value === "fyi" || value === "done" || value === "spam" || value === "trash"
    ? value
    : undefined;
}

function parseInboxAction(value: string | null): InboxRecommendedAction | "all" | undefined {
  return value === "reply" || value === "create_work" || value === "review" || value === "none" || value === "all"
    ? value
    : undefined;
}

function parseInboxSort(value: string | null): InboxSort | undefined {
  return value === "priority" || value === "newest" ? value : undefined;
}

function parseInboxLimit(value: string | null) {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseLabelFilter(values: string[]): string[] {
  return Array.from(new Set(values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean)));
}
