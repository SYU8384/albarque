import { describe, expect, it } from "vitest";
import { evaluateEmailLabelIntentHardGate, validateEmailLabelIntentProposal } from "./email-label-intent";

describe("expanded deterministic category conditions", () => {
  it("supports visible sender domains for category membership without authentication metadata", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "Mail from hollin.jp",
      counterexamples: "",
      proposal: {
        hardGroups: [{ conditions: [{ type: "visible_domain_family", value: "hollin.jp" }] }],
        vetoes: [],
        semanticRemainder: null,
        explanation: []
      }
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateEmailLabelIntentHardGate(result.policy, {
      sender: "Office <office@dept.hollin.jp>",
      subject: "Notice"
    })).toMatchObject({ eligible: true, deterministicMatch: true });
  });

  it("supports literal subject-or-body checks without a semantic runtime", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "Title or content containing urbanism",
      counterexamples: "",
      proposal: {
        hardGroups: [{ conditions: [{ type: "text_contains", value: "urbanism" }] }],
        vetoes: [],
        semanticRemainder: null,
        explanation: []
      }
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateEmailLabelIntentHardGate(result.policy, {
      sender: "a@example.org",
      subject: "Weekly update",
      text: "New urbanism article"
    })).toMatchObject({ eligible: true, deterministicMatch: true });
  });
});
