import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { getAiUsage, parseUsagePeriod } from "@/lib/server/ai-usage";
import { ensureAiCatalog } from "@/lib/server/ai-catalog-refresh";

export const runtime = "nodejs";

/** Tokens and estimated cost of the assistant's work, for Settings > AI usage. */
export const GET = withRouteAuth(async (user, request) => {
  const days = parseUsagePeriod(request.nextUrl.searchParams.get("days"));
  // Prices come from the catalog; a stale one is refreshed for the next visit.
  void ensureAiCatalog();
  return NextResponse.json({ usage: await getAiUsage(user.id, days) }, { headers: { "Cache-Control": "no-store" } });
});
