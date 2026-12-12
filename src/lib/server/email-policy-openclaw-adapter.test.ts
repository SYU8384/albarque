vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, available: true, reason: "ready" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compilePolicy, evaluateMessage } from "./email-policy-engine";
import { createOpenClawMailPolicyAdapter } from "./email-policy-openclaw-adapter";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  getWorkspaceForUser: vi.fn(),
  ensureOpenClawUserBinding: vi.fn(),
  recordAgentUsageEvent: vi.fn()
}));

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: () => ({ id:"openclaw",run: mocks.run })
}));
vi.mock("./workspace-store", () => ({
  getWorkspaceForUser: mocks.getWorkspaceForUser
}));
vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: mocks.ensureOpenClawUserBinding
}));
vi.mock("./agent-usage", () => ({
  recordAgentUsageEvent: mocks.recordAgentUsageEvent
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: vi.fn(() => ({}))
}));

describe("createOpenClawMailPolicyAdapter", () => {
  beforeEach(() => {
    mocks.run.mockReset().mockResolvedValue({
      emailLabelIntentProposal: { clarification: "Which sender should be included?" }
    });
    mocks.getWorkspaceForUser.mockReset().mockResolvedValue({ projects: [], localePreference: "en" });
    mocks.ensureOpenClawUserBinding.mockReset().mockResolvedValue({ agentId: "agent-1", workspaceSlug: "workspace-1" });
    mocks.recordAgentUsageEvent.mockReset().mockResolvedValue(undefined);
  });

  it("disables OpenClaw tools while compiling a category policy", async () => {
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    await expect(adapter.compile({ definition: "GitHub mail", target: { kind: "category", id: "label-1" } })).resolves.toMatchObject({
      clarification: "Which sender should be included?"
    });

    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ mode: "compile_email_label_intent" });
    expect(mocks.run.mock.calls[0][1]).toMatchObject({
      userId: "user-1",
      openClawAgentId: "agent-1",
      disableTools: true
    });
  });

  it.each([
    "emails sent and from the domain albarque.com",
    "Emails sent to and received from the domain albarque.com",
    "Mail to/from example.org",
    "Messages from and to support@example.org"
  ])("compiles both directions directly from a simple definition: %s", async definition => {
    const proposal = await createOpenClawMailPolicyAdapter("user-1", {} as never).compile({
      definition, target: { kind: "category", id: "label-1" }
    });
    const value = definition.endsWith("support@example.org") ? "support@example.org"
      : definition.endsWith("example.org") ? "example.org" : "albarque.com";
    const address = value.includes("@");
    expect(proposal.clarification).toBeUndefined();
    expect(proposal.clauses).toEqual([
      { conditions: [{ type: address ? "exact_sender" : "visible_domain_family", value }], semanticCondition: null },
      { conditions: [{ type: address ? "exact_recipient" : "recipient_domain", value }], semanticCondition: null }
    ]);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("matches either direction without authentication, and ignores body-only mentions", async () => {
    const entitlement = { status: "active" as const, smartMatchingEnabled: true, aiFirstAllowance: 10, aiFirstUsed: 0, allowanceResetAt: null, trialEndsAt: null };
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    const policy = await compilePolicy({
      definition: "emails sent and from the domain albarque.com",
      target: { kind: "category", id: "label-1" }, entitlement
    }, adapter);
    const cases: Array<[string, { recipients?: string[]; cc?: string[]; bcc?: string[] }, number]> = [
      ["manager@albarque.com", {}, 1],
      ["user@example.org", { recipients: ["support@albarque.com"] }, 1],
      ["user@example.org", { cc: ["support@albarque.com"] }, 1],
      ["user@example.org", { bcc: ["support@albarque.com"] }, 1],
      ["manager@albarque.com.evil.org", {}, 0],
      ["user@example.org", { recipients: ["support@evilalbarque.com"] }, 0],
      ["user@example.org", {}, 0]
    ];
    for (const [sender, fields, expected] of cases) {
      const result = await evaluateMessage({ entitlement, message: {
        id: "mail-1", subject: "albarque.com", text: "albarque.com", sender, ...fields
      }, policies: [{ id: "label-1", version: 1, policy }] }, adapter);
      expect(result.matches).toHaveLength(expected);
    }
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(["Mail to/from GitHub", "Mail to/from example.org except newsletters", "Mail mentioning to/from example.org"])("does not consume incomplete or qualified definitions: %s", async definition => {
    await createOpenClawMailPolicyAdapter("user-1", {} as never).compile({ definition, target: { kind: "category", id: "label-1" } });
    expect(mocks.run).toHaveBeenCalledOnce();
  });
  it("preserves extra constraints for runtime compilation", async () => {
    await createOpenClawMailPolicyAdapter("user-1", {} as never).compile({
      definition: "emails sent and from the domain albarque.com about invoices except newsletters",
      target: { kind: "category", id: "label-1" }
    });
    expect(mocks.run).toHaveBeenCalledOnce();
  });
  it("accepts clause-first MiniMax output without legacy compatibility projections", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "visible_domain_family", value: "github.com" }], semanticCondition: null }],
        vetoes: [],
        explanation: ["Mail from github.com"]
      }
    });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    await expect(adapter.compile({ definition: "Mail from github.com", target: { kind: "category", id: "label-1" } })).resolves.toMatchObject({
      clauses: [{ conditions: [{ type: "visible_domain_family", value: "github.com" }], semanticCondition: null }],
      vetoes: []
    });
  });

  it("asks for a sender identity instead of recycling an inferred domain that was not in the description", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "visible_domain_family", value: "github.com" }], semanticCondition: null }],
        vetoes: [],
        explanation: ["Mail from GitHub"]
      }
    });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);

    await expect(adapter.compile({ definition: "GitHub mail\n\nClarification answer: Only mail sent by GitHub", target: { kind: "category", id: "label-1" } })).resolves.toMatchObject({
      clarification: "Which sender email address or domain should match? Copy it from one of the emails, then continue."
    });
  });

  it("offers a trust option carrying the literal domain when grounding rejects an inferred sender domain", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "authenticated_domain_family", value: "github.com" }], semanticCondition: null }],
        vetoes: [],
        explanation: ["Mail from github.com"]
      }
    });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    const proposal = await adapter.compile({ definition: "GitHub mail", target: { kind: "category", id: "label-1" } });

    expect(proposal.clarificationOptions).toEqual(["Yes — the sender domain is github.com"]);
  });

  it("offers a trust option for an inferred sender address when grounding rejects it", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "exact_sender", value: "notifications@github.com" }], semanticCondition: null }],
        vetoes: [],
        explanation: ["Mail from notifications@github.com"]
      }
    });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    const proposal = await adapter.compile({ definition: "GitHub mail", target: { kind: "category", id: "label-1" } });

    expect(proposal.clarificationOptions).toEqual(["Yes — the sender is notifications@github.com"]);
  });

  it("accepts the inferred domain once the user vouches for it through the trust option", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "authenticated_domain_family", value: "github.com" }], semanticCondition: null }],
        vetoes: [],
        explanation: ["Mail from github.com"]
      }
    });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    const proposal = await adapter.compile({
      definition: "GitHub mail\n\nClarification answer: Yes — the sender domain is github.com",
      target: { kind: "category", id: "label-1" }
    });

    expect(proposal.clarification).toBeUndefined();
    expect(proposal.clauses).toEqual([{ conditions: [{ type: "authenticated_domain_family", value: "github.com" }], semanticCondition: null }]);
  });

  it("accepts recipient aliases through compile and keeps recipients in semantic runtime input", async () => {
    const clauses = ["privacy@albarque.com", "support@albarque.com"].map(value => ({
      conditions: [{ type: "exact_recipient", value }], semanticCondition: null
    }));
    mocks.run.mockResolvedValueOnce({ emailLabelIntentProposal: { clauses, vetoes: [], explanation: [] } });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    expect(await adapter.compile({ definition: "Emails sent to privacy@albarque.com or support@albarque.com", target: { kind: "category", id: "label-1" } })).toMatchObject({ clauses });
    mocks.run.mockResolvedValueOnce({ bundledMailPolicyResult: { decisions: [] } });
    await adapter.evaluate({ message: { id: "mail", sender: "customer@example.org", subject: "Help", recipients: ["support@albarque.com"], cc: ["cc@example.org"], bcc: ["bcc@example.org"] }, candidates: [] });
    expect(mocks.run.mock.calls.at(-1)?.[0].inboundEmailEvent).toMatchObject({
      to: ["support@albarque.com"], cc: ["cc@example.org"], bcc: ["bcc@example.org"]
    });
  });

  it("sends saved organizations only for category candidates and disables tools", async () => {
    mocks.run.mockResolvedValue({ bundledMailPolicyResult: { decisions: [] } });
    const adapter = createOpenClawMailPolicyAdapter("owner", {} as never);
    const message = { id: "mail", sender: "person@example.org", subject: "Seminar", senderOrganizations: ["Waseda"] };
    const candidate = { policyId: "rule", policyVersion: 1, clauseIndex: 0, semanticCondition: "Waseda related" };
    await adapter.evaluate({ message, candidates: [{ ...candidate, target: { kind: "category", id: "label" } }] });
    expect(mocks.run.mock.calls[0][0].bundledMailPolicyInput.senderOrganizations).toEqual(["Waseda"]);
    expect(mocks.run.mock.calls[0][1].disableTools).toBe(true);
    await adapter.evaluate({ message, candidates: [{ ...candidate, target: { kind: "workflow", view: "important" } }] });
    expect(mocks.run.mock.calls[1][0].bundledMailPolicyInput.senderOrganizations).toBeUndefined();
  });

  it.each(["model clarification", "invalid conditions"])("replaces unrelated sender/content choices for recipient requests: %s", async mode => {
    mocks.run.mockResolvedValueOnce({ emailLabelIntentProposal: mode === "model clarification" ? {
      clarification: "Only match the sender or anything mentioning Albarque?",
      clarificationOptions: ["Only match if the email is from Albarque", "Match anything mentioning Albarque"]
    } : {
      clauses: [{ conditions: [{ type: "exact_sender", value: "privacy@albarque.com" }], semanticCondition: null }],
      vetoes: [], explanation: []
    } });
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    const result = await adapter.compile({
      definition: "Emails sent to privacy@albarque.com or support@albarque.com",
      target: { kind: "category", id: "label-1" }
    });
    expect(result.clarification).toContain("recipient");
    expect(result.clarificationOptions).toEqual(["Match emails addressed to privacy@albarque.com or support@albarque.com"]);
    expect(result.clauses).toEqual([]);
  });

  it("keeps a useful semantic clarification for recipient mail", async () => {
    mocks.run.mockResolvedValueOnce({ emailLabelIntentProposal: {
      clarification: "Should this include paid invoices or only unpaid invoices?",
      clarificationOptions: ["Paid and unpaid invoices", "Only unpaid invoices"]
    } });
    const result = await createOpenClawMailPolicyAdapter("user-1", {} as never).compile({
      definition: "Invoices sent to support@albarque.com", target: { kind: "category", id: "label-1" }
    });
    expect(result.clarificationOptions).toEqual(["Paid and unpaid invoices", "Only unpaid invoices"]);
  });

  it("records a missing policy proposal as a failed runtime-contract response", async () => {
    mocks.run.mockResolvedValueOnce({});
    const adapter = createOpenClawMailPolicyAdapter("user-1", {} as never);
    await expect(adapter.compile({ definition: "Mail from github.com", target: { kind: "category", id: "label-1" } })).rejects.toMatchObject({
      code: "runtime_contract_failure"
    });
    expect(mocks.recordAgentUsageEvent).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      errorClass: "runtime_contract_failure"
    }), expect.anything());
  });

  it("accepts semantic-only clauses and more than three OR clauses for a plain category name", async () => {
    const clauses = [
      { conditions: [], semanticCondition: "Mail about Waseda University" },
      { conditions: [{ type: "text_contains", value: "Waseda" }], semanticCondition: null },
      { conditions: [], semanticCondition: "Mail from Waseda staff or students" },
      { conditions: [{ type: "body_contains", value: "Waseda" }], semanticCondition: null }
    ];
    mocks.run.mockResolvedValueOnce({ emailLabelIntentProposal: { clauses, vetoes: [], explanation: ["Waseda mail"] } });
    const proposal = await createOpenClawMailPolicyAdapter("user-1", {} as never).compile({
      definition: "Waseda", target: { kind: "category", id: "label-1" }
    });
    expect(proposal.clarification).toBeUndefined();
    expect(proposal.clauses).toHaveLength(4);
  });

  it("fails as an invalid policy instead of asking again when a condition is malformed", async () => {
    mocks.run.mockResolvedValueOnce({
      emailLabelIntentProposal: {
        clauses: [{ conditions: [{ type: "exact_sender", value: "Waseda" }], semanticCondition: null }],
        vetoes: [],
        explanation: []
      }
    });
    await expect(createOpenClawMailPolicyAdapter("user-1", {} as never).compile({
      definition: "Only mail from Waseda", target: { kind: "category", id: "label-1" }
    })).rejects.toMatchObject({ code: "invalid_policy" });
  });
});
