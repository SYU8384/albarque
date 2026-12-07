vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntime } from "@/lib/agent-runtime";
import {
  EmailTriageRuleProposalRequestError,
  EmailTriageRuleProposalRuntimeError,
  emailTriageRuleProposalErrorStatus,
  proposeEmailTriageRule
} from "./email-triage-rule-proposals";

const mocks = vi.hoisted(() => ({
  getEmailLabel: vi.fn(),
  getEmailTriageContext: vi.fn(),
  getWorkspaceForUser: vi.fn(),
  ensureOpenClawUserBinding: vi.fn()
}));

vi.mock("./email-triage", () => ({
  getEmailTriageContext: mocks.getEmailTriageContext
}));
vi.mock("./email-triage-label-store", () => ({
  getEmailLabel: mocks.getEmailLabel
}));

vi.mock("./workspace-store", () => ({
  getWorkspaceForUser: mocks.getWorkspaceForUser
}));

vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: mocks.ensureOpenClawUserBinding
}));

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: vi.fn(() => ({}))
}));

function runtimeWith(...results: unknown[]) {
  const run = vi.fn();
  for (const result of results) {
    if (result instanceof Error) run.mockRejectedValueOnce(result);
    else run.mockResolvedValueOnce(result);
  }
  return { runtime: { run } as unknown as AgentRuntime, run };
}

const scopedContext = {
  scope: "category",
  categories: [{ id: "label-hollin" }, { id: "label-other" }],
  rules: [{ id: "legacy-1", scopeLabelId: "label-hollin" }, { id: "legacy-2" }],
  ruleSets: [{ id: "set-1", scopeLabelId: "label-hollin" }, { id: "set-2" }]
};

describe("proposeEmailTriageRule", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getEmailLabel.mockResolvedValue({ id: "label-hollin", kind: "custom", status: "active" });
    mocks.getEmailTriageContext.mockResolvedValue(scopedContext);
    mocks.getWorkspaceForUser.mockResolvedValue({ projects: [], localePreference: "en" });
    mocks.ensureOpenClawUserBinding.mockResolvedValue({ agentId: "agent-1", workspaceSlug: "user-1" });
  });

  it("preserves meaning and exceptions without widening to the sender", async () => {
    const meaning = "Research conference announcements, excluding payment problems";
    const { runtime } = runtimeWith({ emailTriageRuleProposal: { originalIntent: meaning, target: { kind: "workflow", view: "important" }, groups: [{ conditions: [{ matchType: "semantic_matches", matchValue: meaning }] }], summary: meaning, warnings: [] } });
    const proposal = await proposeEmailTriageRule("user-1", { instruction: meaning, target: { kind: "workflow", view: "important" }, clientRequestId: "semantic-1" }, { runtime });
    expect(proposal.groups).toEqual([{ conditions: [{ matchType: "semantic_matches", matchValue: meaning }] }]);
  });

  it("locks category scope and destination while returning editable conditions", async () => {
    const { runtime, run } = runtimeWith({
      emailTriageRuleProposal: {
        originalIntent: "wrong",
        target: { kind: "workflow", view: "fyi" },
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
        summary: "Course mail goes to Important.",
        warnings: []
      }
    });

    const proposal = await proposeEmailTriageRule("user-1", {
      instruction: "all mail about 都市分析入門",
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      clientRequestId: "request-1"
    }, { runtime });

    expect(proposal.target).toEqual({ kind: "workflow", view: "important" });
    expect(proposal.originalIntent).toBe("all mail about 都市分析入門");
    expect(proposal.groups[0].conditions[0].matchValue).toBe("都市分析入門");
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][0].emailTriageContext).toMatchObject({
      categories: [{ id: "label-hollin" }],
      rules: [{ id: "legacy-1", scopeLabelId: "label-hollin" }],
      ruleSets: [{ id: "set-1", scopeLabelId: "label-hollin" }]
    });
    expect(run.mock.calls[0][1]).toMatchObject({ disableTools: true, idempotencyKey: "email-triage-rule-proposal:request-1:initial" });
  });

  it("makes exactly one strict repair attempt after prose-only output", async () => {
    const { runtime, run } = runtimeWith(
      { reply: "I drafted the rule for you." },
      {
        emailTriageRuleProposal: {
          originalIntent: "course mail",
          target: { kind: "workflow", view: "fyi" },
          groups: [{ conditions: [{ matchType: "text_contains", matchValue: "都市分析入門" }] }],
          summary: "Course mail goes to Important.",
          warnings: []
        }
      }
    );

    const proposal = await proposeEmailTriageRule("user-1", {
      instruction: "course mail",
      target: { kind: "workflow", view: "important" },
      clientRequestId: "request-repair"
    }, { runtime });

    expect(proposal.groups).toHaveLength(1);
    expect(proposal.target).toEqual({ kind: "workflow", view: "important" });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0].userMessage).toContain("Do not answer with prose");
    expect(run.mock.calls[1][1]).toMatchObject({ idempotencyKey: "email-triage-rule-proposal:request-repair:repair" });
  });

  it("repairs malformed groups instead of throwing before the repair attempt", async () => {
    const { runtime, run } = runtimeWith(
      { emailTriageRuleProposal: { groups: "not-an-array", summary: "done", warnings: [] } },
      {
        emailTriageRuleProposal: {
          groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
          summary: "Editable now.",
          warnings: []
        }
      }
    );

    await expect(proposeEmailTriageRule("user-1", {
      instruction: "course mail",
      target: { kind: "workflow", view: "important" },
      clientRequestId: "request-malformed"
    }, { runtime })).resolves.toMatchObject({ summary: "Editable now." });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("returns a request error when both structured attempts are unusable", async () => {
    const { runtime, run } = runtimeWith({ reply: "done" }, { reply: "still done" });

    const promise = proposeEmailTriageRule("user-1", {
      instruction: "course mail",
      target: { kind: "workflow", view: "important" },
      clientRequestId: "request-failed"
    }, { runtime });

    await expect(promise).rejects.toBeInstanceOf(EmailTriageRuleProposalRequestError);
    await expect(promise).rejects.toMatchObject({ message: expect.stringContaining("editable conditions") });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("maps runtime transport failures to a service error without claiming a draft", async () => {
    const { runtime, run } = runtimeWith(new Error("gateway unavailable"));

    const promise = proposeEmailTriageRule("user-1", {
      instruction: "course mail",
      target: { kind: "workflow", view: "important" },
      clientRequestId: "request-runtime"
    }, { runtime });

    await expect(promise).rejects.toBeInstanceOf(EmailTriageRuleProposalRuntimeError);
    expect(emailTriageRuleProposalErrorStatus(await promise.catch((error) => error))).toBe(503);
    expect(run).toHaveBeenCalledOnce();
  });

  it("rejects an archived scope before invoking the runtime", async () => {
    mocks.getEmailLabel.mockResolvedValue({ id: "label-hollin", kind: "custom", status: "archived" });
    const { runtime, run } = runtimeWith();

    await expect(proposeEmailTriageRule("user-1", {
      instruction: "course mail",
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      clientRequestId: "request-archived"
    }, { runtime })).rejects.toMatchObject({ message: "Rule scope must be an active customized category." });
    expect(run).not.toHaveBeenCalled();
  });
  it.each([undefined, "important"])("preserves selected category effects through model drafting (%s)", async (workflowView) => {
    const target = { kind: "category" as const, labelId: "label-hollin", ...(workflowView ? { workflowView: workflowView as "important" } : {}) };
    const { runtime, run } = runtimeWith({ emailTriageRuleProposal: { target: { kind: "workflow", view: "spam" }, groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "wenlinalt@gmail.com" }] }], summary: "Match the sender", warnings: [] } });
    const result = await proposeEmailTriageRule("user-1", { instruction: "emails from wenlinalt@gmail.com should also be in Hollin", target, clientRequestId: "sender-rule" }, { runtime });
    expect(result.target).toEqual(target);
    expect(run.mock.calls[0][0].userMessage).toContain("even when not already assigned");
    expect(run.mock.calls[0][0].userMessage).toContain(workflowView ? "Also set workflow to important" : "Do not set a workflow");
  });

});

