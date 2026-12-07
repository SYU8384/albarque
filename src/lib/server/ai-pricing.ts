import { aiCatalogProvider, aiCatalogProviders, isLoopbackAddress, type CatalogPrice } from "./ai-catalog";

/**
 * Prices for the AI usage page, from the models.dev catalog (ai-catalog.ts). They are
 * list prices per million tokens, so a cost worked out from them is an
 * estimate: a provider's bill can differ (discounts, batch rates, taxes).
 */

/** The provider that sells a model first-hand is the best guess for an unknown gateway. */
const FIRST_PARTY = ["openai", "anthropic", "google", "mistral", "xai", "deepseek", "groq"];

export const FREE: CatalogPrice = { input: 0, output: 0 };

/**
 * The price of `modelKey` as served by `provider` (a catalog provider id when
 * the connection was made from the catalog). Models on this computer are free.
 * Returns null when no price is known.
 */
export function modelPrice(provider: string | null | undefined, modelKey: string | null | undefined, baseUrl?: string | null): CatalogPrice | null {
  if (!modelKey) return null;
  if (baseUrl && isLoopbackAddress(baseUrl)) return FREE;
  const own = provider ? aiCatalogProvider(provider) : undefined;
  if (own && isLoopbackAddress(own.baseUrl)) return FREE;
  const listed = own?.models.find((model) => model.id === modelKey);
  if (listed) return listed.cost ?? null;
  // A key such as "anthropic/claude-x" names the maker; try it, then the plain id.
  const slash = modelKey.indexOf("/");
  if (slash > 0) {
    const maker = aiCatalogProvider(modelKey.slice(0, slash));
    const price = maker?.models.find((model) => model.id === modelKey.slice(slash + 1))?.cost;
    if (price) return price;
  }
  const bare = slash > 0 ? modelKey.slice(slash + 1) : modelKey;
  for (const id of FIRST_PARTY) {
    const price = aiCatalogProvider(id)?.models.find((model) => model.id === bare)?.cost;
    if (price) return price;
  }
  for (const entry of aiCatalogProviders()) {
    const price = entry.models.find((model) => model.id === bare)?.cost;
    if (price) return price;
  }
  return null;
}

/** Dollars for one call. Cached input is billed at the cache price when there is one. */
export function callCostUsd(price: CatalogPrice, usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }) {
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  const cachedRate = price.cacheRead ?? price.input;
  return (fresh * price.input + cached * cachedRate + usage.outputTokens * price.output) / 1_000_000;
}
