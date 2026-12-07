import { describe, expect, it } from "vitest";
import { summarizeAccountPlan } from "./account-plan";

describe("account plan identity", () => {
  const now = new Date("2026-10-17T12:00:00Z");
  it.each(["billing", "grandfathered_alpha", "temporary_trial"] as const)("preserves %s access", source => {
    expect(summarizeAccountPlan({ source, status: "active", smartMatchingEnabled: true }, now)).toMatchObject({ tier: "pro", source });
  });
  it.each(["expired", "past_due"] as const)("uses Free for %s grants despite a stale enabled flag", status => {
    expect(summarizeAccountPlan({ source: "billing", status, smartMatchingEnabled: true }, now).tier).toBe("free");
  });
  it("does not grant Pro from provenance or an active status alone", () => {
    expect(summarizeAccountPlan({ source: "grandfathered_alpha", status: "active", smartMatchingEnabled: false }, now).tier).toBe("free");
  });
  it("expires trials at the boundary without changing their source", () => {
    const trial = { source: "temporary_trial", status: "trial", smartMatchingEnabled: true, trialEndsAt: now.toISOString() } as const;
    expect(summarizeAccountPlan(trial, new Date(now.getTime() - 1)).tier).toBe("pro");
    expect(summarizeAccountPlan(trial, now)).toMatchObject({ tier: "free", source: "temporary_trial", status: "expired" });
  });
});