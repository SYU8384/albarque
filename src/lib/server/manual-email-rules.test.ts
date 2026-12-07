import { describe, expect, it, vi } from "vitest";
import { compilePolicy, evaluateMessage, type EmailMatchingEntitlement } from "./email-policy-engine";

const free: EmailMatchingEntitlement = { status: "expired", smartMatchingEnabled: false, aiFirstAllowance: 0, aiFirstUsed: 0, allowanceResetAt: null, trialEndsAt: null };

describe("free deterministic policies", () => {
  it.each([
    { type: "exact_sender" as const, value: "a@example.org" },
    { type: "authenticated_domain_family" as const, value: "example.org" },
    { type: "subject_contains" as const, value: "meeting" },
    { type: "text_contains" as const, value: "invoice" },
  ])("compiles and matches $type without any AI call", async condition => {
    const adapter = { compile: vi.fn(), evaluate: vi.fn() };
    const policy = await compilePolicy({ definition: "Manual rule", target: { kind: "category", id: "category" }, entitlement: free, proposal: { clauses: [{ conditions: [condition] }] } }, adapter);
    const result = await evaluateMessage({ message: { id: "m", sender: "a@example.org", normalizedFromEmail: "a@example.org", dkimDomain: "example.org", dmarcResult: "pass", spfResult: "pass", subject: "Meeting tomorrow", text: "Invoice attached" }, policies: [{ id: "p", version: 1, policy }], entitlement: free }, adapter);
    expect(result.matches).toMatchObject([{ source: "deterministic", target: { kind: "category", id: "category" } }]);
    expect(adapter.compile).not.toHaveBeenCalled(); expect(adapter.evaluate).not.toHaveBeenCalled();
  });
  it("retains deterministic OR clauses while skipping semantic clauses", async () => {
    const adapter = { compile: vi.fn(), evaluate: vi.fn() };
    const policy = await compilePolicy({ definition: "Manual rule", target: { kind: "category", id: "category" }, entitlement: { ...free, status: "active", smartMatchingEnabled: true }, proposal: { clauses: [{ semanticCondition: "a useful meeting" }, { conditions: [{ type: "subject_contains", value: "meeting" }] }] } }, adapter);
    const result = await evaluateMessage({ message: { id: "m", sender: "x@y.org", subject: "meeting" }, policies: [{ id: "p", version: 1, policy }], entitlement: free }, adapter);
    expect(result.matches).toHaveLength(1); expect(adapter.evaluate).not.toHaveBeenCalled();
  });
  it("refuses free natural-language compilation and semantic proposals", async () => {
    const adapter = { compile: vi.fn(), evaluate: vi.fn() };
    await expect(compilePolicy({ definition: "Interpret this", target: { kind: "category", id: "c" }, entitlement: free }, adapter)).rejects.toMatchObject({ code: "entitlement_required" });
    await expect(compilePolicy({ definition: "Interpret this", target: { kind: "category", id: "c" }, entitlement: free, proposal: { clauses: [{ semanticCondition: "work related" }] } }, adapter)).rejects.toMatchObject({ code: "entitlement_required" });
    expect(adapter.compile).not.toHaveBeenCalled();
  });
});
