import { describe, expect, it, vi } from "vitest";
import {
  entitlementFromWorkspaceSettings,
  getEmailMatchingEntitlement,
  temporaryTrialEntitlement
} from "./email-matching-entitlements";

describe("email matching entitlement hardening", () => {
  it("expires a temporary trial at its server-owned end time", () => {
    expect(entitlementFromWorkspaceSettings({
      email_matching_status: "trial",
      email_smart_matching_enabled: true,
      email_ai_first_allowance: 25,
      email_ai_first_used: 3,
      email_trial_ends_at: "2026-08-01T00:00:00.000Z",
      email_entitlement_source: "temporary_trial"
    }, new Date("2026-08-01T00:00:00.000Z"))).toMatchObject({
      status: "expired",
      smartMatchingEnabled: false,
      trialEndsAt: "2026-08-01T00:00:00.000Z"
    });
  });

  it("gives a workspace created after migration a bounded Smart trial", () => {
    expect(temporaryTrialEntitlement(new Date("2026-07-26T00:00:00.000Z"))).toMatchObject({
      status: "trial",
      smartMatchingEnabled: true,
      aiFirstAllowance: 100,
      aiFirstUsed: 0,
      trialEndsAt: "2026-08-09T00:00:00.000Z",
      source: "temporary_trial"
    });
  });

  it("treats a missing workspace-settings row as free without a trial", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    const from = vi.fn().mockReturnValue({ select });
    const entitlement = await getEmailMatchingEntitlement(
      "user-1",
      { from } as never,
      new Date("2026-07-26T00:00:00.000Z")
    );
    expect(entitlement).toMatchObject({ status: "expired", source: "free", smartMatchingEnabled: false, trialEndsAt: null });
  });
});
