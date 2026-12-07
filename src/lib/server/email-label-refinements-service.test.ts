vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntime } from "@/lib/agent-runtime";
import type { EmailLabelSummary, EmailTriageContext } from "@/lib/types";

const { evaluateLabelPolicyMatchMock } = vi.hoisted(() => ({ evaluateLabelPolicyMatchMock: vi.fn() }));

vi.mock("./email-triage", () => ({
  cancelEmailLabelPolicyInterpretation: vi.fn(),
  createEmailLabelPolicyInterpretation: vi.fn(),
  getEmailTriageContext: vi.fn()
}));
vi.mock("./email-category-matching", async importOriginal => ({
  ...await importOriginal<typeof import("./email-category-matching")>(),
  evaluateLabelPolicyMatch: evaluateLabelPolicyMatchMock
}));
vi.mock("./email-triage-label-store", () => ({
  getEmailLabel: vi.fn()
}));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: vi.fn() }));
vi.mock("./openclaw-bindings", () => ({ ensureOpenClawUserBinding: vi.fn(async () => ({ agentId: "agent-1", workspaceSlug: "user-1" })) }));

import { getEmailTriageContext } from "./email-triage";
import { getEmailLabel } from "./email-triage-label-store";
import { getWorkspaceForUser } from "./workspace-store";
import {
  approveEmailLabelRefinement,
  emailLabelRefinementErrorStatus,
  proposeEmailLabelRefinement,
  rejectEmailLabelRefinement
} from "./email-label-refinements";

const label: EmailLabelSummary = {
  id: "label-1", slug: "clients", name: "Clients", kind: "custom", description: "Client mail",
  routingInstructions: "Client mail", counterexamples: "", applicationMode: "auto", status: "active",
  createdBy: "user", isPinned: false, isHidden: false, showInUnfilteredInbox: true, updatedAt: "2026-07-16T00:00:00.000Z"
};
const context: EmailTriageContext = { scope: "full", workflowDestinations: [], categories: [label], rules: [], ruleSets: [], conflicts: [] };
const storedRow = {
  id: "proposal-1", label_id: "label-1", client_request_id: "request-1", instruction: "Exclude alumni",
  plain_language_changes: ["Exclude alumni."], definition_patch: {}, rule_changes: [], source_message_id: null,
  source_message_change: { action: "none", reason: "No source." }, warnings: [],
  preview: { scanned: 0, boundedTo: { days: 30, messages: 100, sample: 20 }, changes: [] },
  base_label_updated_at: "2026-07-16T00:00:00.000Z", status: "pending", created_at: "2026-07-16T00:00:00.000Z", updated_at: "2026-07-16T00:00:00.000Z"
};

function proposalReadDb(row: typeof storedRow | null) {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
  return { from: vi.fn(() => builder) };
}

describe("email label refinement service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    evaluateLabelPolicyMatchMock.mockReturnValue({ matched: false, confidence: 0, reason: "No match." });
    vi.mocked(getEmailLabel).mockResolvedValue(label);
    vi.mocked(getEmailTriageContext).mockResolvedValue(context);
    vi.mocked(getWorkspaceForUser).mockResolvedValue({ localePreference: "en" } as never);
  });

  it("returns the existing tenant-and-label-scoped proposal without invoking OpenClaw", async () => {
    const db = proposalReadDb(storedRow);
    const run = vi.fn();
    const result = await proposeEmailLabelRefinement("user-1", "label-1", {
      instruction: "Exclude alumni", clientRequestId: "request-1"
    }, { db: db as never, runtime: { id: "openclaw", run } as AgentRuntime });

    expect(result.id).toBe("proposal-1");
    expect(run).not.toHaveBeenCalled();
    expect(getEmailLabel).not.toHaveBeenCalled();
    expect(db.from).toHaveBeenCalledWith("email_label_refinement_proposals");
  });

  it("returns 503 and persists nothing when OpenClaw is unavailable", async () => {
    const db = proposalReadDb(null);
    const runtime = { id: "openclaw", run: vi.fn(async () => ({ reply: "Unavailable", citations: [], proposedMutations: [], error: "offline" })) } as AgentRuntime;

    const promise = proposeEmailLabelRefinement("user-1", "label-1", {
      instruction: "Exclude alumni", clientRequestId: "request-1"
    }, { db: db as never, runtime });
    await expect(promise).rejects.toSatisfy((error: unknown) => emailLabelRefinementErrorStatus(error) === 503);
    expect(db.from).toHaveBeenCalledTimes(1);
  });

  it("returns 422 and persists nothing for invalid agent output", async () => {
    const db = proposalReadDb(null);
    const runtime = { id: "openclaw", run: vi.fn(async () => ({ reply: "No proposal", citations: [], proposedMutations: [] })) } as AgentRuntime;

    const promise = proposeEmailLabelRefinement("user-1", "label-1", {
      instruction: "Exclude alumni", clientRequestId: "request-1"
    }, { db: db as never, runtime });
    await expect(promise).rejects.toSatisfy((error: unknown) => emailLabelRefinementErrorStatus(error) === 422);
    expect(db.from).toHaveBeenCalledTimes(1);
  });

  it.each([
    { heading: "previews the proposed definition instead of the current definition", withRule: false },
    { heading: "previews visible text and ignores a phrase found only in HTML markup", withRule: true },
  ])("$heading", async ({ withRule }) => {
    const proposalBuilder: Record<string, unknown> = {};
    proposalBuilder.select = vi.fn(() => proposalBuilder);
    proposalBuilder.eq = vi.fn(() => proposalBuilder);
    proposalBuilder.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    proposalBuilder.insert = vi.fn((input: Record<string, unknown>) => ({
      select: () => ({
        single: async () => ({
          data: {
            ...storedRow,
            definition_patch: input.definition_patch,
            plain_language_changes: input.plain_language_changes,
            preview: input.preview
          },
          error: null
        })
      })
    }));
    const messagesBuilder: Record<string, unknown> = {};
    messagesBuilder.select = vi.fn(() => messagesBuilder);
    messagesBuilder.eq = vi.fn(() => messagesBuilder);
    messagesBuilder.gte = vi.fn(() => messagesBuilder);
    messagesBuilder.order = vi.fn(() => messagesBuilder);
    messagesBuilder.limit = vi.fn(async () => ({
      data: [{
        id: "message-1",
        sender: "Client <client@example.com>",
        subject: withRule ? "Newsletter" : "Project update",
        text_body: withRule ? null : "A current client project update.",
        html_body: withRule ? "<p>Client <strong>project update</strong></p>" : null,
        received_at: "2026-07-16T00:00:00.000Z"
      }, ...(withRule ? [{
        id: "markup-only",
        sender: "Client <client@example.com>",
        subject: "Newsletter",
        text_body: null,
        html_body: '<p data-topic="project update">The newsletter is ready.</p>',
        received_at: "2026-07-16T00:00:00.000Z"
      }] : [])],
      error: null
    }));
    const db = {
      from: vi.fn((table: string) => table === "email_messages" ? messagesBuilder : proposalBuilder)
    };
    evaluateLabelPolicyMatchMock.mockImplementation((candidate: EmailLabelSummary) => ({
      matched: !withRule && candidate.routingInstructions === "Current client project updates",
      confidence: 1,
      reason: "Definition comparison."
    }));
    const runtime = {
      id: "openclaw",
      run: vi.fn(async () => ({
        reply: "Proposal ready.",
        citations: [],
        proposedMutations: [],
        emailLabelRefinementProposal: {
          plainLanguageChanges: ["Match current client project updates."],
          definitionPatch: withRule ? {} : { definition: "Current client project updates" },
          ruleChanges: withRule ? [{
            action: "create",
            condition: { type: "text_contains", value: "project update" },
            summary: "Match project updates."
          }] : [],
          sourceMessageChange: { action: "none", reason: "No source message change." },
          warnings: []
        }
      }))
    } as AgentRuntime;

    const result = await proposeEmailLabelRefinement("user-1", "label-1", {
      instruction: "Match current client project updates", clientRequestId: "request-new-definition"
    }, { db: db as never, runtime });

    expect(result.preview?.changes).toEqual([{
      messageId: "message-1",
      before: "not_matched",
      after: "matched",
      reason: "Expected to join this category."
    }]);
    if (!withRule) expect(evaluateLabelPolicyMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ routingInstructions: "Current client project updates" }),
      expect.objectContaining({ id: "message-1" })
    );
  });

  it("maps stale transactional approvals to 409", async () => {
    const readDb = proposalReadDb(storedRow);
    const db = {
      from: readDb.from,
      rpc: vi.fn(async () => ({ data: null, error: { message: "Email label refinement proposal is stale" } }))
    };
    const promise = approveEmailLabelRefinement("user-1", "label-1", "proposal-1", db as never);
    await expect(promise).rejects.toSatisfy((error: unknown) => emailLabelRefinementErrorStatus(error) === 409);
  });

  it("rejects a pending proposal without touching the category", async () => {
    const rejected = { ...storedRow, status: "rejected" as const };
    const readBuilder: Record<string, unknown> = {};
    readBuilder.select = vi.fn(() => readBuilder);
    readBuilder.eq = vi.fn(() => readBuilder);
    readBuilder.maybeSingle = vi.fn(async () => ({ data: storedRow, error: null }));
    const updateBuilder: Record<string, unknown> = {};
    updateBuilder.eq = vi.fn(() => updateBuilder);
    updateBuilder.select = vi.fn(() => updateBuilder);
    updateBuilder.single = vi.fn(async () => ({ data: rejected, error: null }));
    const table = { select: readBuilder.select, update: vi.fn(() => updateBuilder) };
    const db = { from: vi.fn(() => table) };

    const result = await rejectEmailLabelRefinement("user-1", "label-1", "proposal-1", db as never);
    expect(result.status).toBe("rejected");
    expect(table.update).toHaveBeenCalledWith(expect.objectContaining({ status: "rejected" }));
    expect(db.from).toHaveBeenCalledTimes(2);
  });
});
