import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readiness: vi.fn(),
  evaluate: vi.fn(async () => ({ status: "evaluated", matches: [], rejectedDecisions: [], openClawCalled: false })),
}));
vi.mock("./ai-capabilities", () => ({ modelReadiness: mocks.readiness }));
vi.mock("./email-policy-engine", () => ({
  evaluateMessage: mocks.evaluate,
  messageContentHash: () => "hash",
  policyEvaluationCacheKey: () => "key",
}));
vi.mock("./email-policy-openclaw-adapter", () => ({ createOpenClawMailPolicyAdapter: () => ({}) }));
vi.mock("./email-matching-entitlements", () => ({ reserveAiFirstAllowance: vi.fn(), settleAiFirstAllowance: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));

import { evaluateSmartEmailMatching } from "./smart-email-matching-orchestration";

const request = (status = "active") => ({
  userId: "owner",
  message: { id: "m-1" },
  policies: [],
  entitlement: { smartMatchingEnabled: true, status, aiFirstAllowance: null },
}) as unknown as Parameters<typeof evaluateSmartEmailMatching>[0];

describe("smart email matching", () => {
  beforeEach(() => { mocks.readiness.mockReset(); mocks.evaluate.mockClear(); });

  it("matches without AI when the policy workflow is not ready", async () => {
    mocks.readiness.mockResolvedValue("cooling_down");
    await evaluateSmartEmailMatching(request());
    expect(mocks.readiness).toHaveBeenCalledWith("evaluate_email_policies");
    expect(mocks.evaluate).toHaveBeenCalledWith(expect.objectContaining({ entitlement: expect.objectContaining({ smartMatchingEnabled: false }) }), expect.anything());
  });

  it("does not ask about readiness for an account without smart matching", async () => {
    await evaluateSmartEmailMatching(request("expired"));
    expect(mocks.readiness).not.toHaveBeenCalled();
    expect(mocks.evaluate).toHaveBeenCalledWith(expect.objectContaining({ entitlement: expect.objectContaining({ smartMatchingEnabled: false }) }), expect.anything());
  });
});
