import { describe, expect, it } from "vitest";
import { evaluateEmailLabelIntentHardGate, validateEmailLabelIntentProposal } from "./email-label-intent";

describe("custom category intent compilation", () => {
  it("falls back past an unavailable DKIM domain sentinel", () => {
    const policy = {
      version: 1 as const,
      definitionHash: "hash",
      hardGroups: [{ conditions: [{ type: "authenticated_domain_family" as const, value: "hollin.jp" }] }],
      vetoes: [],
      semanticRemainder: null,
      explanation: []
    };

    expect(evaluateEmailLabelIntentHardGate(policy, {
      sender: "Office <office@hollin.jp>",
      subject: "Seminar",
      normalizedFromEmail: "office@hollin.jp",
      dkimDomain: "none",
      spfResult: "pass",
      dmarcResult: "fail"
    }).eligible).toBe(true);
  });

  it("does not treat a DKIM sentinel by itself as authentication evidence", () => {
    const policy = {
      version: 1 as const,
      definitionHash: "hash",
      hardGroups: [{ conditions: [{ type: "authenticated_domain_family" as const, value: "hollin.jp" }] }],
      vetoes: [],
      semanticRemainder: null,
      explanation: []
    };

    expect(evaluateEmailLabelIntentHardGate(policy, {
      sender: "Office <office@hollin.jp>",
      subject: "Seminar",
      normalizedFromEmail: "office@hollin.jp",
      dkimDomain: "none",
      spfResult: "fail",
      dmarcResult: "fail"
    }).eligible).toBe(false);
  });

  it("compiles a sender-context domain into an authenticated domain-family gate", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "All mail from hollin.jp",
      counterexamples: "",
      proposal: {
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }],
        vetoes: [],
        semanticRemainder: null,
        explanation: ["The sender must be authenticated as hollin.jp or one of its subdomains."]
      }
    });

    expect(result).toMatchObject({
      ok: true,
      policy: {
        version: 1,
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }],
        semanticRemainder: null
      }
    });
  });

  it("rejects a sender-domain gate when the definition only asks for content mentions", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "Messages that mention hollin.jp in the subject or body",
      counterexamples: "",
      proposal: {
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }],
        vetoes: [],
        semanticRemainder: "Mentions hollin.jp in the subject or body",
        explanation: []
      }
    });

    expect(result).toEqual({
      ok: false,
      clarification: "The domain hollin.jp is mentioned as content, not as an authenticated sender constraint."
    });
  });

  it("rejects identity values invented by the compiler", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "Mail from the university administration",
      counterexamples: "",
      proposal: {
        hardGroups: [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }],
        vetoes: [],
        semanticRemainder: "University administration mail",
        explanation: []
      }
    });

    expect(result).toEqual({
      ok: false,
      clarification: "The proposed authenticated domain hollin.jp does not appear in the category definition."
    });
  });

  it("rejects a model proposal that omits an explicit sender-domain constraint", () => {
    expect(validateEmailLabelIntentProposal({
      definition: "Mail from example.edu about research administration",
      counterexamples: "",
      proposal: {
        hardGroups: [],
        vetoes: [],
        semanticRemainder: "Research administration",
        explanation: []
      }
    })).toEqual({
      ok: false,
      clarification: "The authenticated sender domain example.edu was omitted from the proposed policy."
    });
  });

  it("grounds exact senders, list IDs, literal subjects, and counterexample vetoes", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "Messages from grants@example.org OR from mailing list faculty.example.org with subject containing ‘deadline’",
      counterexamples: "Exclude sender spam@example.org",
      proposal: {
        hardGroups: [
          { conditions: [{ type: "exact_sender", value: "grants@example.org" }] },
          { conditions: [{ type: "list_id", value: "faculty.example.org" }, { type: "subject_contains", value: "deadline" }] }
        ],
        vetoes: [{ type: "exact_sender", value: "spam@example.org" }],
        semanticRemainder: null,
        explanation: []
      }
    });
    expect(result).toMatchObject({ ok: true });
  });

  it("returns the compiler clarification without activating an ambiguous policy", () => {
    expect(validateEmailLabelIntentProposal({
      definition: "Important university things",
      counterexamples: "",
      proposal: {
        hardGroups: [],
        vetoes: [],
        semanticRemainder: null,
        explanation: [],
        clarification: "Should ‘university’ mean the sender identity or email content?"
      }
    })).toEqual({
      ok: false,
      clarification: "Should ‘university’ mean the sender identity or email content?"
    });
  });

  it("uses OR groups, AND conditions, domain families, and vetoes when gating a message", () => {
    const policy = {
      version: 1 as const,
      definitionHash: "hash",
      hardGroups: [
        { conditions: [{ type: "authenticated_domain_family" as const, value: "hollin.jp" }, { type: "subject_contains" as const, value: "payroll" }] },
        { conditions: [{ type: "exact_sender" as const, value: "grants@example.org" }] }
      ],
      vetoes: [{ type: "authenticated_domain_family" as const, value: "alumni.hollin.jp" }],
      semanticRemainder: null,
      explanation: []
    };

    expect(evaluateEmailLabelIntentHardGate(policy, {
      sender: "Office <payroll@dept.hollin.jp>",
      normalizedFromEmail: "payroll@dept.hollin.jp",
      dkimDomain: "dept.hollin.jp",
      subject: "June payroll",
      listId: null,
      spfResult: "pass",
      dmarcResult: "pass"
    })).toMatchObject({ eligible: true, deterministicMatch: true });

    expect(evaluateEmailLabelIntentHardGate(policy, {
      sender: "Alumni <news@alumni.hollin.jp>",
      normalizedFromEmail: "news@alumni.hollin.jp",
      dkimDomain: "alumni.hollin.jp",
      subject: "Payroll news",
      listId: null,
      spfResult: "pass",
      dmarcResult: "pass"
    })).toMatchObject({ eligible: false, vetoed: true });
  });
});
