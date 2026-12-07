import { describe, expect, it } from "vitest";
import { memoryRecallWeight } from "./memory-recall-ranking";

describe("memory recall timing", () => {
  const today = Date.parse("2026-11-06T00:00:00Z");
  const old = "2025-01-01T00:00:00Z";
  it("gently discounts older time-sensitive evidence", () => {
    expect(memoryRecallWeight(old, false, false, today)).toBeGreaterThan(0.75);
    expect(memoryRecallWeight(old, false, false, today)).toBeLessThan(memoryRecallWeight("2026-11-06", false, false, today));
  });
  it("preserves standing preferences and keeps expired evidence searchable", () => {
    expect(memoryRecallWeight(old, true, false, today)).toBe(1);
    expect(memoryRecallWeight(old, false, true, today)).toBeGreaterThan(0);
    expect(memoryRecallWeight(old, false, true, today)).toBeLessThan(memoryRecallWeight(old, false, false, today));
  });
});
