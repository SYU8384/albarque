import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { aiCatalogProvider, aiCatalogSource, aiCatalogSummaries } from "@/lib/server/ai-catalog";
import { ensureAiCatalog } from "@/lib/server/ai-catalog-refresh";

/**
 * The provider list for the desktop app's AI provider settings. Without a
 * query it returns every provider without its models; with ?provider=<id> it
 * returns that provider's models. A list more than a day old is refreshed in
 * the background, for the next request.
 */
export const GET = withRouteAuth(async (_user, request) => {
  if (process.env.ALBARQUE_DESKTOP !== "1") return NextResponse.json({ error: "not_desktop" }, { status: 404 });
  void ensureAiCatalog();
  const id = request.nextUrl.searchParams.get("provider");
  if (id === null) return NextResponse.json({ ...aiCatalogSource(), providers: aiCatalogSummaries() });
  const provider = aiCatalogProvider(id);
  if (!provider) return NextResponse.json({ error: "invalid_provider" }, { status: 404 });
  return NextResponse.json({ id: provider.id, models: provider.models.map(({ id, name, toolCall, context }) => ({ id, name, toolCall, ...(context ? { context } : {}) })) });
});
