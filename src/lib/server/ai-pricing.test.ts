import { describe, expect, it } from "vitest";
import { priceOf } from "../../../scripts/update-ai-catalog.mjs";
import { callCostUsd, FREE, modelPrice } from "./ai-pricing";

describe("priceOf", () => {
  it("keeps list prices per million tokens and drops incomplete ones", () => {
    expect(priceOf({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 })).toEqual({ cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } });
    expect(priceOf({ input: 0, output: 0 })).toEqual({ cost: { input: 0, output: 0 } });
    expect(priceOf({ input: 3 })).toEqual({});
    expect(priceOf({ input: -1, output: 2 })).toEqual({});
    expect(priceOf(undefined)).toEqual({});
  });
});

describe("modelPrice", () => {
  it("prices a catalog model from its own provider", () => {
    const price = modelPrice("anthropic", "claude-haiku-4-5-20251001");
    expect(price).toMatchObject({ input: expect.any(Number), output: expect.any(Number) });
    expect(price!.output).toBeGreaterThan(price!.input);
  });

  it("treats models on this computer as free", () => {
    expect(modelPrice("ollama", "llama3")).toEqual(FREE);
    expect(modelPrice("custom", "anything", "http://127.0.0.1:1234/v1")).toEqual(FREE);
  });

  it("falls back to the maker named in the key, then to the bare id", () => {
    expect(modelPrice("my-gateway", "anthropic/claude-haiku-4-5-20251001")).toEqual(modelPrice("anthropic", "claude-haiku-4-5-20251001"));
    expect(modelPrice("my-gateway", "claude-haiku-4-5-20251001")).toEqual(modelPrice("anthropic", "claude-haiku-4-5-20251001"));
  });

  it("returns null for an unknown model", () => {
    expect(modelPrice("openai", "no-such-model-xyz")).toBeNull();
    expect(modelPrice("openai", "")).toBeNull();
  });
});

describe("callCostUsd", () => {
  it("bills cached input at the cache price", () => {
    const price = { input: 2, output: 10, cacheRead: 0.5 };
    expect(callCostUsd(price, { inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(3);
    expect(callCostUsd(price, { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 500_000 })).toBeCloseTo(1.25);
    // Never more cached tokens than input tokens.
    expect(callCostUsd(price, { inputTokens: 100, outputTokens: 0, cachedInputTokens: 1_000 })).toBeCloseTo(0.00005);
  });
});

it("bills cache writes at their own price", () => {
  expect(callCostUsd({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }, { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 400_000, cacheWriteInputTokens: 200_000 })).toBeCloseTo(0.8 + 0.08 + 0.5);
});
