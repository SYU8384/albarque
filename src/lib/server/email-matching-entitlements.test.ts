import { describe, expect, it, vi } from "vitest";
import {
  entitlementFromWorkspaceSettings,
  getEmailMatchingEntitlement,
  reserveAiFirstAllowance,
  temporaryGrandfatheredEntitlement
} from "./email-matching-entitlements";

describe("email matching entitlements", () => {
  it("gives existing alpha workspaces grandfathered Smart and unlimited AI-first access", () => {
    expect(temporaryGrandfatheredEntitlement()).toMatchObject({
      status: "active",
      smartMatchingEnabled: true,
      aiFirstAllowance: null,
      source: "grandfathered_alpha"
    });
  });

  it("reads trial limits from server-owned workspace settings", () => {
    expect(entitlementFromWorkspaceSettings({
      email_matching_status: "trial",
      email_smart_matching_enabled: true,
      email_ai_first_allowance: 25,
      email_ai_first_used: 3,
      email_allowance_reset_at: "2026-08-01T00:00:00.000Z",
      email_upgrade_url: "https://example.org/upgrade",
      email_entitlement_source: "temporary_trial"
    })).toMatchObject({
      status: "trial",
      smartMatchingEnabled: true,
      aiFirstAllowance: 25,
      aiFirstUsed: 3,
      upgradeUrl: "https://example.org/upgrade"
    });
  });

  it("uses one atomic reservation RPC and reports exhaustion without overspending", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ reservation_id: null, reserved: false, remaining: 0 }], error: null });
    const result = await reserveAiFirstAllowance("user-1", "message-1", "hash-1", { rpc } as never);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("reserve_email_ai_first_allowance", expect.objectContaining({ p_units: 1 }));
    expect(result).toEqual({ reserved: false, remaining: 0 });
  });

  it("has no paid plan in the local app, and reads no workspace settings", async () => {
    vi.stubEnv("ALBARQUE_DATABASE", "local");
    const db = { from: vi.fn() };
    try {
      expect(await getEmailMatchingEntitlement("user", db as never)).toMatchObject({ status: "active", aiFirstAllowance: null });
      expect(db.from).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
