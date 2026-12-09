import catalog from "./ai-catalog.json";
import { offered } from "./ai-catalog-build.mjs";
import { isLoopbackAddress } from "./model-call/connection";
import type { ModelProtocol } from "./model-call";

export { isLoopbackAddress };

/**
 * The AI providers offered in the desktop app's settings, from models.dev
 * (MIT licence, (c) 2025 models.dev). The app ships a snapshot, rebuilt with
 * `npm run ai-catalog:update`; a running desktop app refreshes it once a day
 * (ai-catalog-refresh.ts), so new models and prices arrive without a release.
 */
export type CatalogProtocol = ModelProtocol;
/** US dollars per million tokens. */
export type CatalogPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
export type CatalogModel = { id: string; name: string; toolCall: boolean; context?: number; baseUrl?: string; protocol?: CatalogProtocol; cost?: CatalogPrice };
export type CatalogProvider = { id: string; name: string; baseUrl: string; protocol: CatalogProtocol; doc?: string; models: CatalogModel[] };
export type CatalogProviderSummary = Omit<CatalogProvider, "models"> & { local: boolean; modelCount: number };
export type AiCatalog = { source: string; generatedAt: string; providers: CatalogProvider[] };

/** The snapshot bundled with this version of the app. */
export const BUNDLED_AI_CATALOG: AiCatalog = catalog as AiCatalog;

let current: AiCatalog = BUNDLED_AI_CATALOG;
let byId = new Map(current.providers.map((provider) => [provider.id, provider]));

/** Replaces the catalog in use, for the refresh and for tests. */
export function setAiCatalog(next: AiCatalog) {
  // A list cached by an earlier version may still hold a provider Albarque no longer offers.
  const providers = next.providers.filter((provider) => offered(provider.id))
    .map((provider) => ({ ...provider, models: provider.models.filter((model) => offered(provider.id, model.id)) }));
  current = { ...next, providers };
  byId = new Map(providers.map((provider) => [provider.id, provider]));
}

/** Where the list came from and when models.dev produced it. */
export function aiCatalogSource() {
  return { source: current.source, generatedAt: current.generatedAt };
}

export function aiCatalogProviders(): readonly CatalogProvider[] {
  return current.providers;
}

/** Shown first, in this order; the rest follow by name. */
const FEATURED = ["openai", "anthropic", "openrouter", "ollama", "lmstudio"];


export function aiCatalogProvider(id: string): CatalogProvider | undefined {
  return byId.get(id);
}

export function aiCatalogSummaries(): CatalogProviderSummary[] {
  const rank = (id: string) => { const index = FEATURED.indexOf(id); return index < 0 ? FEATURED.length : index; };
  return [...current.providers]
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name))
    .map(({ models, ...provider }) => ({ ...provider, local: isLoopbackAddress(provider.baseUrl), modelCount: models.length }));
}

/** Where and how to call a model. A model the catalog doesn't list uses the provider's address. */
export function resolveCatalogModel(provider: CatalogProvider, modelId: string) {
  const model = provider.models.find((entry) => entry.id === modelId);
  return {
    baseUrl: model?.baseUrl ?? provider.baseUrl,
    protocol: model?.protocol ?? provider.protocol,
    toolCall: model ? model.toolCall : null,
  };
}
