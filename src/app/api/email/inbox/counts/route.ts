import { NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { getInboxUnreadCounts } from "@/lib/server/email-inbox-projection";
import { getInboxCountBundle } from "@/lib/server/email-inbox-counts";
import { inboxAccountScope, normalizeInboxQuery } from "@/lib/inbox-query";
import { withRouteAuth } from "@/lib/server/route-envelope";
import type { InboxQuery } from "@/lib/inbox-query";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request) => {
  const startedAt = performance.now();
  const search = request.nextUrl.searchParams;
  let payload: unknown;
  if (search.get("bundle") === "true") {
    const query = normalizeInboxQuery({
      ...inboxAccountScope(search.getAll("accountId")),
      workflows: search.getAll("workflow") as InboxQuery["workflows"],
      category: search.getAll("category"),
      priority: (search.get("priority") ?? "all") as InboxQuery["priority"],
      flag: (search.get("flag") ?? "all") as InboxQuery["flag"],
      flagged: search.get("flagged") === "true",
      q: search.get("q") ?? "",
      includeOutgoing: search.get("includeOutgoing") === "true",
      conversations: search.get("conversations") === "true",
    });
    if (!query) return NextResponse.json({ error: "Invalid inbox query." }, { status: 400 });
    payload = await getInboxCountBundle(user.id, {
      ...inboxAccountScope(search.getAll("accountId")),
      workflows: query.workflows, label: query.category,
      priority: query.priority === "all" ? undefined : query.priority,
      flag: query.flag === "all" ? undefined : query.flag,
      flagged: query.flagged, query: query.q || undefined,
      includeOutgoing: query.includeOutgoing,
      conversations: query.conversations,
    });
  } else {
    payload = { unreadCounts: await getInboxUnreadCounts(user.id) };
  }
  return NextResponse.json(payload, {
    headers: { "Server-Timing": `inbox-counts;dur=${(performance.now() - startedAt).toFixed(1)}` },
  });
}, { mappers: [emailApiErrorResponse] });
