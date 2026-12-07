import { expect, it } from "vitest";
import { estimateLunaCost, LlmCostMeter } from "./llm-cost";

it("prices cached input and output once, including reasoning in output", () => {
  expect(estimateLunaCost("openai/gpt-6-luna", { input_tokens: 1_000_000, output_tokens: 100_000, input_tokens_details: { cached_tokens: 600_000 }, output_tokens_details: { reasoning_tokens: 90_000 } }))
    .toMatchObject({ nanoUsd: 167_000_000, cacheUnknown: false });
});
it("applies long-context multipliers per call rather than to an aggregate tool turn", () => {
  const meter = new LlmCostMeter("gpt-6-luna");
  meter.add({ prompt_tokens: 200_000, completion_tokens: 10_000, prompt_tokens_details: { cached_tokens: 0 } });
  meter.add({ prompt_tokens: 200_000, completion_tokens: 10_000, prompt_tokens_details: { cached_tokens: 0 } });
  expect(meter.snapshot().raw).toMatchObject({ cost_nano_usd: 50_000_000, cost_priced_calls: 2, cost_unpriced_calls: 0 });
  expect(estimateLunaCost("gpt-6-luna", { input_tokens: 272_000, output_tokens: 0 })?.nanoUsd).toBe(27_200_000);
  expect(estimateLunaCost("gpt-6-luna", { input_tokens: 272_001, output_tokens: 0 })?.nanoUsd).toBe(54_400_200);
});
it("preserves known spend when usage or later inference is missing, excluding capacity refusals", () => {
  const meter = new LlmCostMeter("gpt-6-luna");
  meter.add({ prompt_tokens: 1000, completion_tokens: 100 });
  meter.add(undefined); meter.failed(false); meter.failed(true);
  expect(meter.snapshot().raw).toMatchObject({ cost_nano_usd: 150_000, cost_priced_calls: 1, cost_unpriced_calls: 2, cost_cache_unknown_calls: 1 });
});
it.each([
  ["another-model", { input_tokens: 10, output_tokens: 2 }],
  ["gpt-6-luna", { input_tokens: null, output_tokens: 2 }],
  ["gpt-6-luna", { input_tokens: -1, output_tokens: 2 }],
  ["gpt-6-luna", { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 11 } }],
  ["gpt-6-luna", { input_tokens: 10, output_tokens: 2, input_tokens_details: { cache_creation_tokens: 5 } }]
])("does not price unsupported or malformed usage", (model, usage) => {
  expect(estimateLunaCost(model as string, usage)).toBeNull();
});

it("prices the live cache_write_tokens field at the default 30m rate without double counting input", () => {
  expect(estimateLunaCost("gpt-6-luna", { input_tokens: 12000, output_tokens: 0, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 12000 } }))
    .toMatchObject({ nanoUsd: 1_500_000, cacheUnknown: false, writes30m: 12000, writes12h: 0 });
});
it("prices mixed write lifetimes and preserves numeric audit details across tool calls", () => {
  const meter = new LlmCostMeter("gpt-6-luna");
  meter.add({ input_tokens: 12000, output_tokens: 1000, input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000, cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 } } });
  expect(meter.snapshot().raw).toMatchObject({ cost_nano_usd: 2_015_000, cost_cached_tokens: 4000, cost_write_30m_tokens: 3000, cost_write_12h_tokens: 4000, cost_priced_calls: 1, cost_unpriced_calls: 0 });
});
it.each([
  { cached_tokens: 8, cache_write_tokens: 3 },
  { cached_tokens: 0, cache_write_tokens: -1 },
  { cached_tokens: 0, cache_write_tokens: 7, cache_write_tokens_details: { ttl_30m_tokens: 3, ttl_12h_tokens: 3 } },
  { cached_tokens: 0, cache_write_tokens: 7, cache_write_tokens_details: { ttl_30m_tokens: 7, ttl_12h_tokens: 0, ttl_unknown_tokens: 1 } }
])("leaves malformed or unknown write accounting unpriced", details => {
  expect(estimateLunaCost("gpt-6-luna", { input_tokens: 10, output_tokens: 1, input_tokens_details: details })).toBeNull();
});

it("keeps cache counts for models it does not price", () => {
  const meter = new LlmCostMeter("claude-sonnet-5-5");
  meter.add({ prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 30 } });
  expect(meter.snapshot().raw).toMatchObject({ cost_cached_tokens: 60, cost_cache_write_tokens: 30, cost_unpriced_calls: 1 });
});
