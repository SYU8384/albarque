import { describe, expect, it, vi } from "vitest";
import {
  compilePolicy,
  evaluateMessage,
  type EmailMatchingEntitlement,
  type MailPolicyRuntimeAdapter
} from "./email-policy-engine";

const smartEntitlement: EmailMatchingEntitlement = {
  status: "active",
  smartMatchingEnabled: true,
  aiFirstAllowance: 10,
  aiFirstUsed: 0,
  allowanceResetAt: "2026-08-01T00:00:00.000Z",
  trialEndsAt: null
};

describe("paid-first smart email policy engine", () => {
  it("compiles deterministic clauses as Fast and evaluates sender, domain, subject, and body without a runtime call", async () => {
    const adapter: MailPolicyRuntimeAdapter = {
      compile: vi.fn(),
      evaluate: vi.fn()
    };
    const policy = await compilePolicy({
      definition: "Mail from hollin.jp with urbanism in the title or content",
      target: { kind: "category", id: "important" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{
          conditions: [
            { type: "visible_domain_family", value: "hollin.jp" },
            { type: "text_contains", value: "urbanism" }
          ],
          semanticCondition: null
        }],
        vetoes: [],
        explanation: ["Visible sender domain and message text are sufficient."]
      }
    }, adapter);

    const result = await evaluateMessage({
      message: {
        id: "message-1",
        sender: "Office <office@hollin.jp>",
        subject: "Weekly bulletin",
        text: "This week in urbanism"
      },
      policies: [{ id: "policy-1", version: 2, policy }],
      entitlement: smartEntitlement
    }, adapter);

    expect(policy.executionClass).toBe("fast");
    expect(result.matches).toEqual([expect.objectContaining({ policyId: "policy-1", source: "deterministic" })]);
    expect(adapter.evaluate).not.toHaveBeenCalled();
  });

  it("checks branch-local hard gates and bundles all remaining semantic decisions into one call", async () => {
    const adapter: MailPolicyRuntimeAdapter = {
      compile: vi.fn(),
      evaluate: vi.fn().mockResolvedValue({
        runtimeRequestId: "runtime-1",
        decisions: [
          { policyId: "collaboration", clauseIndex: 0, matched: true, confidence: 0.91, reason: "Requests collaboration." },
          { policyId: "price", clauseIndex: 0, matched: false, confidence: 0.88, reason: "No price request." }
        ]
      })
    };
    const collaboration = await compilePolicy({
      definition: "Mail from partners@example.org asking for collaboration",
      target: { kind: "category", id: "collaboration" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{
          conditions: [{ type: "authenticated_domain_family", value: "partners.example.org" }],
          semanticCondition: "The sender is asking to collaborate."
        }],
        vetoes: [],
        explanation: []
      }
    }, adapter);
    const price = await compilePolicy({
      definition: "Mail from partners@example.org asking for a price",
      target: { kind: "category", id: "price" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{
          conditions: [{ type: "authenticated_domain_family", value: "partners.example.org" }],
          semanticCondition: "The sender is asking for a price."
        }],
        vetoes: [],
        explanation: []
      }
    }, adapter);
    const ineligible = await compilePolicy({
      definition: "Mail from other.example.org asking for collaboration",
      target: { kind: "category", id: "other" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{
          conditions: [{ type: "authenticated_domain_family", value: "other.example.org" }],
          semanticCondition: "The sender is asking to collaborate."
        }],
        vetoes: [],
        explanation: []
      }
    }, adapter);

    const result = await evaluateMessage({
      message: {
        id: "message-2",
        sender: "Partner <hello@partners.example.org>",
        normalizedFromEmail: "hello@partners.example.org",
        dkimDomain: "partners.example.org",
        dmarcResult: "pass",
        subject: "Proposal",
        text: "Could we work together on this?"
      },
      policies: [
        { id: "collaboration", version: 3, policy: collaboration },
        { id: "price", version: 4, policy: price },
        { id: "other", version: 1, policy: ineligible }
      ],
      entitlement: smartEntitlement
    }, adapter);

    expect(adapter.evaluate).toHaveBeenCalledTimes(1);
    expect(adapter.evaluate).toHaveBeenCalledWith(expect.objectContaining({
      candidates: [
        expect.objectContaining({ policyId: "collaboration" }),
        expect.objectContaining({ policyId: "price" })
      ]
    }));
    expect(result.runtimeRequestId).toBe("runtime-1");
    expect(result.matches).toEqual([expect.objectContaining({ policyId: "collaboration", source: "smart" })]);
  });

  it("keeps messages from the same GitHub sender separate by repository decision", async () => {
    const definition = "GitHub notifications about SYU8384/albarque";
    const adapter: MailPolicyRuntimeAdapter = {
      compile: vi.fn(),
      async evaluate({ message, candidates }) {
        expect(candidates).toEqual([expect.objectContaining({ semanticCondition: definition })]);
        return { decisions: [{ policyId: "repo", clauseIndex: 0, matched: message.id === "related", reason: message.subject }] };
      }
    };
    const policy = await compilePolicy({
      definition, target: { kind: "category", id: "repo" }, entitlement: smartEntitlement,
      proposal: { clauses: [{ conditions: [], semanticCondition: definition }] }
    }, adapter);
    for (const [id, subject] of [["related", "[SYU8384/albarque] Update"], ["other", "[SYU8384/other] Update"]]) {
      const result = await evaluateMessage({
        message: { id, sender: "notifications@github.com", subject },
        policies: [{ id: "repo", version: 2, policy }], entitlement: smartEntitlement
      }, adapter);
      expect(result.matches).toHaveLength(id === "related" ? 1 : 0);
    }
  });

  it("derives AI-first when a semantic clause has no deterministic candidate gate", async () => {
    const adapter: MailPolicyRuntimeAdapter = { compile: vi.fn(), evaluate: vi.fn() };
    const policy = await compilePolicy({
      definition: "Emails asking for collaboration",
      target: { kind: "category", id: "collaboration" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{ conditions: [], semanticCondition: "The sender is asking to collaborate." }],
        vetoes: [],
        explanation: []
      }
    }, adapter);

    expect(policy.executionClass).toBe("ai_first");
  });

  it("pauses automatic policy execution when Smart access is unavailable", async () => {
    const adapter: MailPolicyRuntimeAdapter = { compile: vi.fn(), evaluate: vi.fn() };
    const expired = { ...smartEntitlement, status: "expired" as const, smartMatchingEnabled: false };
    const result = await evaluateMessage({
      message: { id: "message-3", sender: "a@example.org", subject: "urbanism", text: "" },
      policies: [],
      entitlement: expired
    }, adapter);

    expect(result).toMatchObject({ status: "paused", matches: [], openClawCalled: false });
    expect(adapter.evaluate).not.toHaveBeenCalled();
  });

  it("does not let semantic decisions independently authorize destructive workflow targets", async () => {
    const adapter: MailPolicyRuntimeAdapter = {
      compile: vi.fn(),
      evaluate: vi.fn().mockResolvedValue({
        runtimeRequestId: "runtime-2",
        decisions: [{ policyId: "trash", clauseIndex: 0, matched: true, confidence: 0.99, reason: "Looks disposable." }]
      })
    };
    const policy = await compilePolicy({
      definition: "Unwanted messages",
      target: { kind: "workflow", view: "trash" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [{ conditions: [], semanticCondition: "The message is unwanted." }],
        vetoes: [],
        explanation: []
      }
    }, adapter);
    const result = await evaluateMessage({
      message: { id: "message-4", sender: "a@example.org", subject: "Hello", text: "Hi" },
      policies: [{ id: "trash", version: 1, policy }],
      entitlement: smartEntitlement
    }, adapter);

    expect(result.matches).toEqual([]);
    expect(result.rejectedDecisions).toEqual([expect.objectContaining({ policyId: "trash", reason: "semantic_target_requires_deterministic_evidence" })]);
  });
  it("returns an answerable clarification instead of compiling an ambiguous category", async () => {
    const adapter: MailPolicyRuntimeAdapter = {
      compile: vi.fn(),
      evaluate: vi.fn()
    };

    await expect(compilePolicy({
      definition: "Anything related to GitHub",
      target: { kind: "category", id: "github" },
      entitlement: smartEntitlement,
      proposal: {
        clauses: [],
        vetoes: [],
        explanation: [],
        clarification: "Should this include only mail sent by GitHub, or any mail about GitHub?",
        clarificationOptions: ["Only mail sent by GitHub", "Any mail about GitHub"]
      }
    }, adapter)).rejects.toMatchObject({
      code: "clarification_required",
      clarificationOptions: ["Only mail sent by GitHub", "Any mail about GitHub"]
    });

    expect(adapter.compile).not.toHaveBeenCalled();
  });

});
