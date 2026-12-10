import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { aiCatalogProvider, aiCatalogSource, aiCatalogSummaries } from "@/lib/server/ai-catalog";
import { ensureAiCatalog } from "@/lib/server/ai-catalog-refresh";
import { ensureAiRecommendations, recommendedModel, trainingPolicy } from "@/lib/server/ai-recommendations";

/**
 * The provider list for the desktop app's AI provider settings. Without a
 * query it returns every provider without its models; with ?provider=<id> it
 * returns that provider's models with their list prices and the model the
 * settings suggest and what its API terms say about training on what it is
 * sent (both ai-recommendations.ts). A list more than a day old is
 * refreshed in the background, for the next request.
 */
export const GET = withRouteAuth(async (_user, request) => {
  if (process.env.ALBARQUE_DESKTOP !== "1") return NextResponse.json({ error: "not_desktop" }, { status: 404 });
  void ensureAiCatalog();
  void ensureAiRecommendations();
  const id = request.nextUrl.searchParams.get("provider");
  if (id === null) return NextResponse.json({ ...aiCatalogSource(), providers: aiCatalogSummaries() });
  const provider = aiCatalogProvider(id);
  if (!provider) return NextResponse.json({ error: "invalid_provider" }, { status: 404 });
  const recommended = recommendedModel(provider.id, provider.models);
  return NextResponse.json({
    id: provider.id,
    ...(recommended ? { recommended } : {}),
    training: trainingPolicy(provider.id),
    models: provider.models.map(({ id, name, toolCall, context, cost }) => ({
      id, name, toolCall, ...(context ? { context } : {}), ...(cost ? { cost: { input: cost.input, output: cost.output } } : {}),
    })),
  });
});
