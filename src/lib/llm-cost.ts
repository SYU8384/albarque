import type { AgentRuntimeUsage } from "./types";

import {lunaPricing,priceLunaUsage} from "../../infra/runtime/luna-pricing.mjs";
export const LUNA_COST_PRICING=lunaPricing;
const count=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:undefined;
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
/** Historical fallback; new transport records require complete provider details. */
export function estimateLunaCost(model:string|null,value:unknown){
 if(!["gpt-6-luna","openai/gpt-6-luna"].includes(model??""))return null;
 const result=priceLunaUsage(value,{strict:false});
 return result.nanoUsd===null?null:{nanoUsd:result.nanoUsd,cacheUnknown:result.cacheUnknown,cachedTokens:result.cachedTokens??0,writes30m:result.writes30m??0,writes12h:result.writes12h??0,reasoningTokens:result.reasoningTokens??0};
}
/** Accumulate each upstream call before tool execution or output validation can fail. */
export class LlmCostMeter {
  private input = 0;
  private output = 0;
  private nanoUsd = 0;
  private priced = 0;
  private unknown = 0;
  private cacheUnknown = 0;
  private cachedTokens = 0;
  private writes30m = 0;
  private writes12h = 0;
  private reasoningTokens = 0;
  private cacheWrites = 0;
  constructor(private model: string) {}
  add(usage: unknown) {
    const raw = object(usage);
    this.input += count(raw.prompt_tokens ?? raw.input_tokens) ?? 0;
    this.output += count(raw.completion_tokens ?? raw.output_tokens) ?? 0;
    const outDetails = object(raw.output_tokens_details ?? raw.completion_tokens_details);
    const inDetails = object(raw.input_tokens_details ?? raw.prompt_tokens_details);
    this.cacheWrites += count(inDetails.cache_write_tokens) ?? 0;
    const cost = estimateLunaCost(this.model, usage);
    if (!cost) {
      // Not priced here, but the usage page needs the cached count for its estimate.
      this.cachedTokens += count(inDetails.cached_tokens) ?? 0;
      this.reasoningTokens += count(outDetails.reasoning_tokens) ?? 0;
      this.unknown++;
      return;
    }
    this.nanoUsd += cost.nanoUsd;
    this.priced++;
    this.cacheUnknown += Number(cost.cacheUnknown);
    this.cachedTokens += cost.cachedTokens; this.writes30m += cost.writes30m; this.writes12h += cost.writes12h;
    this.reasoningTokens += cost.reasoningTokens;
  }
  failed(beforeInference: boolean) { if (!beforeInference) this.unknown++; }
  snapshot(): AgentRuntimeUsage {
    return { inputTokens: this.input, outputTokens: this.output, totalTokens: this.input + this.output, raw: {
      prompt_tokens: this.input, completion_tokens: this.output, total_tokens: this.input + this.output,
      cost_nano_usd: this.nanoUsd, cost_priced_calls: this.priced, cost_unpriced_calls: this.unknown,
      cost_cached_tokens: this.cachedTokens, cost_cache_write_tokens: this.cacheWrites, cost_write_30m_tokens: this.writes30m, cost_write_12h_tokens: this.writes12h,
      cost_reasoning_tokens: this.reasoningTokens,
      cost_cache_unknown_calls: this.cacheUnknown, cost_pricing_version: LUNA_COST_PRICING.version
    } };
  }
}
