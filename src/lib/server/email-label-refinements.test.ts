import { describe, expect, it, vi } from "vitest";
import type { EmailLabelRefinementProposalResult, EmailLabelSummary, EmailTriageContext } from "@/lib/types";
import { approveEmailLabelRefinement, validateEmailLabelRefinementProposal } from "./email-label-refinements";

const label: EmailLabelSummary = {
  id: "label-1",
  slug: "hollin",
  name: "Hollin",
  kind: "custom",
  description: "Authenticated Hollin University mail",
  routingInstructions: "Authenticated Hollin University mail",
  counterexamples: "",
  applicationMode: "auto",
  status: "active",
  createdBy: "user",
  isPinned: false,
  isHidden: false,
  showInUnfilteredInbox: true,
  updatedAt: "2026-07-16T00:00:00.000Z"
};

const context: EmailTriageContext = {
  scope: "message",
  workflowDestinations: [],
  categories: [label],
  rules: [{
    id: "rule-1",
    matchType: "authenticated_domain",
    matchValue: "hollin.jp",
    action: "assign_category",
    target: { kind: "category", labelId: "label-1" },
    source: "user_explicit",
    enabled: true,
    matchCount: 4
  }],
  ruleSets: [],
  conflicts: [],
  messageDebug: {
    messageId: "message-1",
    subject: "Alumni newsletter",
    sender: "Alumni <news@hollin.jp>",
    matchedRuleId: "rule-1"
  }
};

function proposal(overrides: Partial<EmailLabelRefinementProposalResult> = {}): EmailLabelRefinementProposalResult {
  return {
    plainLanguageChanges: ["Exclude alumni newsletters."],
    definitionPatch: { counterexamples: "Alumni newsletters" },
    ruleChanges: [{ action: "disable", ruleId: "rule-1", summary: "Disable the rule that caused this match." }],
    sourceMessageChange: { action: "remove", reason: "This is an alumni newsletter." },
    warnings: [],
    ...overrides
  };
}

describe("email label refinement validation", () => {
  it("accepts attached rule changes and binds the authoritative source message", () => {
    expect(validateEmailLabelRefinementProposal({
      label,
      context,
      sourceMessageId: "message-1",
      instruction: "Exclude alumni newsletters",
      proposal: proposal()
    })).toMatchObject({
      sourceMessageChange: { messageId: "message-1", action: "remove" },
      ruleChanges: [{ action: "disable", ruleId: "rule-1" }],
      warnings: ["Definition changes are included in the bounded preview below."]
    });
  });

  it("rejects unknown rule IDs supplied by the model", () => {
    expect(() => validateEmailLabelRefinementProposal({
      label,
      context,
      sourceMessageId: "message-1",
      instruction: "Exclude alumni newsletters",
      proposal: proposal({ ruleChanges: [{ action: "disable", ruleId: "rule-other", summary: "Disable it." }] })
    })).toThrow("unknown attached rule");
  });

  it("requires disabling the attached rule that caused a removal", () => {
    expect(() => validateEmailLabelRefinementProposal({
      label,
      context,
      sourceMessageId: "message-1",
      instruction: "Exclude alumni newsletters",
      proposal: proposal({ ruleChanges: [] })
    })).toThrow("disable the exact rule that caused the match");
  });

  it("rejects source-message mutations when no source message was supplied", () => {
    expect(() => validateEmailLabelRefinementProposal({
      label,
      context: { ...context, scope: "full", messageDebug: undefined },
      instruction: "Exclude alumni newsletters",
      proposal: proposal({ sourceMessageChange: { action: "remove", reason: "Remove it." } })
    })).toThrow("source message was not supplied");
  });

  it("applies definition, rule, and source changes through one transactional RPC", async () => {
    const proposalRow = {
      id: "proposal-1",
      label_id: "label-1",
      client_request_id: "request-1",
      instruction: "Exclude alumni newsletters",
      plain_language_changes: ["Exclude alumni newsletters."],
      definition_patch: { counterexamples: "Alumni newsletters" },
      rule_changes: [],
      source_message_id: null,
      source_message_change: { action: "none", reason: "No source message." },
      warnings: [],
      preview: { scanned: 0, boundedTo: { days: 30, messages: 100, sample: 20 }, changes: [] },
      base_label_updated_at: "2026-07-16T00:00:00.000Z",
      status: "pending",
      created_at: "2026-07-16T00:00:00.000Z",
      updated_at: "2026-07-16T00:00:00.000Z"
    };
    const rpc = vi.fn().mockResolvedValue({ data: { ...proposalRow, status: "approved" }, error: null });
    const from = vi.fn(() => { throw new Error("Approval must not perform pre-transaction writes."); });
    const db = { from, rpc };

    const result = await approveEmailLabelRefinement("user-1", "label-1", "proposal-1", db as never);

    expect(rpc).toHaveBeenCalledWith("om_approve_email_label_refinement", {
      p_user_id: "user-1", p_label_id: "label-1", p_proposal_id: "proposal-1"
    });
    expect(from).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "approved" });
  });
});
