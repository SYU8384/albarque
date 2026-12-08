import type { AgentRuntimeUsage } from "@/lib/types";
import { lunaPricing, priceLunaUsage } from "../../../infra/runtime/luna-pricing.mjs";
import { callCostUsd, FREE, modelPrice } from "./ai-pricing";
import { isLoopbackAddress } from "./model-call/connection";
import type { ModelUsage } from "./model-call/types";

/**
 * Usage and its price. Every model call reports one typed usage (ModelUsage);
 * this module prices it once, when the activity row is written, and the usage
 * page and task spend read that stored cost instead of pricing it again.
 *
 * Prices, in order: a model on this computer is free; GPT-6 Luna uses its
 * published table (infra/runtime/luna-pricing.mjs, the table the hosted
 * service bills by); anything else uses the bundled catalog's list prices.
 * A call no price covers is unpriced, never free.
 */

export const LUNA_PRICING_VERSION: number = lunaPricing.version;
const LUNA_MODELS = new Set(["gpt-6-luna", "openai/gpt-6-luna"]);

/** What was priced, as stored in llm_request_activity.cost_source. */
export type CostSource = "local" | "luna" | "catalog" | "mixed" | "unpriced" | "none";
/** The model a call went to: its catalog provider, key and, once resolved, its address. */
export type PriceTarget = { provider?: string | null; modelKey: string; baseUrl?: string };

export const inputTokensOf = (usage: ModelUsage) => usage.freshInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

/** The price of one call in billionths of a dollar, or null when nothing prices it. */
export function priceCall(usage: ModelUsage, target: PriceTarget): { nanoUsd: number; source: "local" | "luna" | "catalog" } | null {
  if (target.baseUrl && isLoopbackAddress(target.baseUrl)) return { nanoUsd: 0, source: "local" };
  const input = inputTokensOf(usage);
  if (LUNA_MODELS.has(target.modelKey)) {
    const long = usage.cacheWrite12hTokens;
    const priced = priceLunaUsage({
      input_tokens: input, output_tokens: usage.outputTokens, total_tokens: input + usage.outputTokens,
      input_tokens_details: { cached_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens,
        ...(long !== undefined ? { cache_write_tokens_details: { ttl_30m_tokens: usage.cacheWriteTokens - long, ttl_12h_tokens: long } } : {}) },
      output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
    }, { strict: false });
    if (priced.nanoUsd !== null) return { nanoUsd: priced.nanoUsd, source: "luna" };
  }
  const price = modelPrice(target.provider, target.modelKey, target.baseUrl);
  if (!price) return null;
  const usd = callCostUsd(price, { inputTokens: input, outputTokens: usage.outputTokens, cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens });
  return { nanoUsd: Math.round(usd * 1e9), source: price === FREE ? "local" : "catalog" };
}

/** What a model call (one or more requests under one lease) used and cost. */
export type CallUsage = AgentRuntimeUsage & {
  inputTokens: number; outputTokens: number; totalTokens: number;
  cost: {
    /** Billionths of a dollar; null when any request went unpriced. */
    nanoUsd: number | null;
    /** The priced requests alone, for task spend, which keeps it beside the unpriced count. */
    pricedNanoUsd: number;
    source: CostSource;
    pricedCalls: number; unpricedCalls: number;
    cacheReadTokens: number; cacheWriteTokens: number; cacheWrite12hTokens: number; reasoningTokens: number;
  };
};

/** Adds up the requests of one model call and prices each as it arrives. */
export class UsageMeter {
  private fresh = 0; private cacheRead = 0; private cacheWrite = 0; private cacheWrite12h = 0; private output = 0; private reasoning = 0;
  private nanoUsd = 0;
  private priced = 0;
  private unpriced = 0;
  private sources = new Set<CostSource>();
  constructor(readonly target: PriceTarget) {}

  /** One request's usage; undefined when the provider did not report complete counts. */
  add(usage: ModelUsage | undefined) {
    if (!usage) { this.unpriced++; return; }
    this.fresh += usage.freshInputTokens; this.cacheRead += usage.cacheReadTokens; this.cacheWrite += usage.cacheWriteTokens;
    this.cacheWrite12h += usage.cacheWrite12hTokens ?? 0; this.output += usage.outputTokens; this.reasoning += usage.reasoningTokens;
    const cost = priceCall(usage, this.target);
    if (!cost) { this.unpriced++; return; }
    this.priced++;
    this.nanoUsd += cost.nanoUsd;
    this.sources.add(cost.source);
  }

  /** A request that failed. One that may have reached the model is counted, unpriced. */
  failed(beforeInference: boolean) { if (!beforeInference) this.unpriced++; }

  snapshot(): CallUsage {
    const input = this.fresh + this.cacheRead + this.cacheWrite;
    const source: CostSource = this.unpriced ? "unpriced" : !this.priced ? "none" : this.sources.size === 1 ? [...this.sources][0] : "mixed";
    return {
      inputTokens: input, outputTokens: this.output, totalTokens: input + this.output,
      // Stored as the activity row's usage_details.
      raw: { input_tokens: input, output_tokens: this.output, total_tokens: input + this.output, cache_read_tokens: this.cacheRead,
        cache_write_tokens: this.cacheWrite, cache_write_12h_tokens: this.cacheWrite12h, reasoning_tokens: this.reasoning,
        priced_calls: this.priced, unpriced_calls: this.unpriced },
      cost: { nanoUsd: this.unpriced ? null : this.nanoUsd, pricedNanoUsd: this.nanoUsd, source, pricedCalls: this.priced, unpricedCalls: this.unpriced,
        cacheReadTokens: this.cacheRead, cacheWriteTokens: this.cacheWrite, cacheWrite12hTokens: this.cacheWrite12h, reasoningTokens: this.reasoning },
    };
  }
}

/** The usage a runtime reports with its reply (runtimeMetadata.usage), from the typed counts. */
export function runtimeUsage(usage: ModelUsage | undefined): AgentRuntimeUsage | undefined {
  if (!usage) return undefined;
  const input = inputTokensOf(usage);
  return {
    inputTokens: input, outputTokens: usage.outputTokens, totalTokens: input + usage.outputTokens,
    raw: { input_tokens: input, output_tokens: usage.outputTokens, total_tokens: input + usage.outputTokens,
      cache_read_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens, reasoning_tokens: usage.reasoningTokens },
  };
}

/** Plain input and output counts, from a runtime that reports nothing else (OpenCode). */
export function plainUsage(input: unknown, output: unknown): ModelUsage | undefined {
  const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const fresh = count(input), out = count(output);
  if (fresh === undefined || out === undefined) return undefined;
  return { freshInputTokens: fresh, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: out, reasoningTokens: 0 };
}

type StoredRow = { cost_nano_usd?: number | string | null; cost_source?: string | null; input_tokens: number | null; output_tokens: number | null; usage_details: Record<string, unknown> | null };

/**
 * The cost of a stored activity row in dollars, or null when it is unpriced.
 * Rows written before costs were stored (no cost_source) are priced from the
 * catalog at read time, the one place an old row is still priced.
 */
export function storedCostUsd(row: StoredRow, legacyTarget: () => PriceTarget | null): number | null {
  if (row.cost_source) return row.cost_source === "unpriced" || row.cost_nano_usd === null || row.cost_nano_usd === undefined ? null : Number(row.cost_nano_usd) / 1e9;
  const input = Math.max(0, row.input_tokens ?? 0), output = Math.max(0, row.output_tokens ?? 0);
  // A call stopped before it reached the model used nothing.
  if (!input && !output) return 0;
  const target = legacyTarget();
  // The address makes a saved provider on this computer free, as it was when these rows were read before.
  const price = target ? modelPrice(target.provider, target.modelKey, target.baseUrl) : null;
  if (!price) return null;
  const details = row.usage_details ?? {};
  return callCostUsd(price, { inputTokens: input, outputTokens: output, cachedInputTokens: legacyCachedTokens(details), cacheWriteInputTokens: positiveCount(details.cost_cache_write_tokens) });
}

const positiveCount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

/**
 * Cached prompt tokens in an old row. Before the meter wrote cost_cached_tokens,
 * each caller stored the provider's own field, so read every place one could be.
 */
export function legacyCachedTokens(details: Record<string, unknown>): number {
  const nested = (key: string) => {
    const value = details[key];
    return value && typeof value === "object" ? positiveCount((value as Record<string, unknown>).cached_tokens) : 0;
  };
  return positiveCount(details.cost_cached_tokens) || positiveCount(details.cached_tokens) ||
    positiveCount(details.cache_read_input_tokens) || nested("prompt_tokens_details") || nested("input_tokens_details");
}
