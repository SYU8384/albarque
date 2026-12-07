import { describe, expect, it, vi } from "vitest";
import { compilePolicy, evaluateMessage, messageContentHash, parseCompiledMailPolicyV2 } from "./email-policy-engine";
import { evaluateEmailLabelIntentHardGate, validateEmailLabelIntentProposal } from "./email-label-intent";
import { emailLabelIntentMessageFromRow } from "./email-triage-message";
import { parseAgentResponse, buildAgentPolicyMessages } from "@/lib/agent-policy";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { EmailMessageTriageRow } from "./email-triage-types";

const entitlement = { status: "active" as const, smartMatchingEnabled: true, aiFirstAllowance: 10, aiFirstUsed: 0, allowanceResetAt: null, trialEndsAt: null };
const definition = "Emails sent to privacy@albarque.com or support@albarque.com";
const clauses = ["privacy@albarque.com", "support@albarque.com"].map(value => ({
  conditions: [{ type: "exact_recipient" as const, value }], semanticCondition: null
}));
const proposal = { clauses, vetoes: [], explanation: [] };
const base = { id: "mail", sender: "customer@example.org", subject: "Help", text: "Hello" };

describe("recipient category policies", () => {
  it("preserves recipient conditions in the runtime JSON contract and teaches recipient direction", () => {
    const response = parseAgentResponse(JSON.stringify({ reply: "Ready", citations: [], proposedMutations: [], emailLabelIntentProposal: proposal }));
    expect(response.emailLabelIntentProposal?.clauses).toEqual(clauses);
    const prompt = buildAgentPolicyMessages({ mode: "compile_email_label_intent", workspaceSnapshot: initialWorkspace, userMessage: definition, emailLabelIntentInput: { definition, counterexamples: "" } }).map(item => item.content).join("\n");
    expect(prompt).toContain("exact_recipient");
    expect(prompt).toContain("recipient_domain");
  });

  it("rejects a sender-only proposal for the user's bidirectional domain request", () => {
    const result = validateEmailLabelIntentProposal({
      definition: "emails sent and from the domain albarque.com", counterexamples: "",
      proposal: { hardGroups: [{ conditions: [{ type: "visible_domain_family", value: "albarque.com" }] }],
        vetoes: [], semanticRemainder: null, explanation: [] }
    });
    expect(result.ok).toBe(false);
  });
  it("requires separate OR branches for a standalone bidirectional identity", () => {
    const sender = { type: "visible_domain_family" as const, value: "albarque.com" };
    const recipient = { type: "recipient_domain" as const, value: "albarque.com" };
    for (const [hardGroups, ok] of [
      [[{ conditions: [sender, recipient] }], false],
      [[{ conditions: [recipient] }], false],
      [[{ conditions: [sender] }, { conditions: [recipient] }, { conditions: [{ type: "body_contains", value: "albarque.com" }] }], false],
      [[{ conditions: [sender] }, { conditions: [recipient] }], true]
    ] as const) {
      expect(validateEmailLabelIntentProposal({
        definition: "emails sent and from the domain albarque.com", counterexamples: "",
        proposal: { hardGroups: hardGroups.map(group => ({ conditions: [...group.conditions] })), vetoes: [], semanticRemainder: null, explanation: [] }
      }).ok).toBe(ok);
    }
  });
  it("grounds two aliases without demanding sender evidence, and rejects omitted recipient constraints", () => {
    const result = validateEmailLabelIntentProposal({ definition, counterexamples: "", proposal: {
      hardGroups: clauses.map(clause => ({ conditions: clause.conditions })), vetoes: [], semanticRemainder: null, explanation: []
    } });
    expect(result.ok).toBe(true);
    expect(validateEmailLabelIntentProposal({ definition, counterexamples: "", proposal: {
      hardGroups: [], vetoes: [], semanticRemainder: "Albarque mail", explanation: []
    } }).ok).toBe(false);
  });

  it("grounds a recipient domain without treating the word domain as a sender constraint", () => {
    expect(validateEmailLabelIntentProposal({ definition: "All emails sent to the domain albarque.com", counterexamples: "", proposal: {
      hardGroups: [{ conditions: [{ type: "recipient_domain", value: "albarque.com" }] }], vetoes: [], semanticRemainder: null, explanation: []
    } }).ok).toBe(true);
  });

  it("rejects content-only recipient values and sender substitutions", () => {
    for (const type of ["exact_recipient", "exact_sender"] as const) {
      expect(validateEmailLabelIntentProposal({ definition: type === "exact_sender" ? definition : "Messages mentioning privacy@albarque.com", counterexamples: "", proposal: {
        hardGroups: [{ conditions: [{ type, value: "privacy@albarque.com" }] }], vetoes: [], semanticRemainder: null, explanation: []
      } }).ok).toBe(false);
    }
  });

  it("supports the same literal as an explicit sender and recipient constraint", () => {
    expect(validateEmailLabelIntentProposal({
      definition: "Mail from support@albarque.com sent to support@albarque.com", counterexamples: "",
      proposal: { hardGroups: [{ conditions: [
        { type: "exact_sender", value: "support@albarque.com" },
        { type: "exact_recipient", value: "support@albarque.com" }
      ] }], vetoes: [], semanticRemainder: null, explanation: [] }
    }).ok).toBe(true);
  });

  it("matches either alias in To, Cc or available Bcc, with display names and case normalization", async () => {
    const adapter = { compile: vi.fn(), evaluate: vi.fn() };
    const policy = await compilePolicy({ definition, target: { kind: "category", id: "albarque" }, entitlement, proposal }, adapter);
    expect(parseCompiledMailPolicyV2(policy)).toEqual(policy);
    for (const recipientFields of [
      { recipients: ["Privacy <PRIVACY@ALBARQUE.COM>"] },
      { recipients: ["someone@example.org"], cc: ["support@albarque.com"] },
      { bcc: ["privacy@albarque.com"] }
    ]) {
      const message = { ...base, ...recipientFields };
      const result = await evaluateMessage({ message, policies: [{ id: "category", version: 1, policy }], entitlement }, adapter);
      expect(result.matches).toHaveLength(1);
      const legacy = { version: 1 as const, definitionHash: "hash", hardGroups: clauses.map(clause => ({ conditions: clause.conditions })), vetoes: [], semanticRemainder: null, explanation: [] };
      expect(evaluateEmailLabelIntentHardGate(legacy, message).eligible).toBe(true);
    }
    for (const message of [
      { ...base, recipients: ["other@albarque.com"] },
      { ...base, sender: "privacy@albarque.com", recipients: ["user@example.org"], text: definition },
      { ...base, recipients: ["privacy@albarque.com.evil.org"] },
      base
    ]) {
      expect((await evaluateMessage({ message, policies: [{ id: "category", version: 1, policy }], entitlement }, adapter)).matches).toHaveLength(0);
    }
    expect(adapter.evaluate).not.toHaveBeenCalled();
  });

  it("matches recipient domains exactly, and preserves AND gates and recipient vetoes", async () => {
    const adapter = { compile: vi.fn(), evaluate: vi.fn() };
    const policy = await compilePolicy({ definition: "Mail sent to albarque.com about help except privacy", target: { kind: "category", id: "domain" }, entitlement, proposal: {
      clauses: [{ conditions: [{ type: "recipient_domain", value: "ALBARQUE.COM" }, { type: "subject_contains", value: "help" }], semanticCondition: null }],
      vetoes: [{ type: "exact_recipient", value: "privacy@albarque.com" }]
    } }, adapter);
    for (const [recipient, subject, count] of [
      ["support@albarque.com", "Help", 1], ["privacy@albarque.com", "Help", 0],
      ["support@sub.albarque.com", "Help", 0], ["support@evilalbarque.com", "Help", 0],
      ["support@albarque.com.evil.org", "Help", 0], ["support@albarque.com", "News", 0]
    ] as const) {
      expect((await evaluateMessage({ message: { ...base, recipients: [recipient], subject }, policies: [{ id: "category", version: 1, policy }], entitlement }, adapter)).matches).toHaveLength(count);
    }
  });

  it("carries stored recipients through legacy row conversion and invalidates caches when they change", () => {
    const row = { id: "mail", sender: base.sender, subject: base.subject, recipients: ["support@albarque.com"], cc: ["cc@example.org"], bcc: ["bcc@example.org"] } as EmailMessageTriageRow;
    expect(emailLabelIntentMessageFromRow(row)).toMatchObject({ recipients: row.recipients, cc: row.cc, bcc: row.bcc });
    const hash = messageContentHash({ ...base, recipients: row.recipients });
    expect(hash).not.toBe(messageContentHash({ ...base, recipients: ["other@example.org"] }));
    expect(hash).not.toBe(messageContentHash({ ...base, recipients: row.recipients, cc: row.cc }));
    expect(hash).not.toBe(messageContentHash({ ...base, recipients: row.recipients, bcc: row.bcc }));
  });
});
