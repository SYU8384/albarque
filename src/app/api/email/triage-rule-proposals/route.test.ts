import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  proposeEmailTriageRule: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-rule-proposals", () => ({
  proposeEmailTriageRule: mocks.proposeEmailTriageRule,
  emailTriageRuleProposalErrorStatus: vi.fn((error: { status?: number }) => error.status)
}));

function request(body: unknown) {
  return new NextRequest("http://localhost/api/email/triage-rule-proposals", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("POST /api/email/triage-rule-proposals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.proposeEmailTriageRule.mockResolvedValue({
      originalIntent: "course mail",
      target: { kind: "workflow", view: "important" },
      groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
      summary: "Course mail goes to Important.",
      warnings: []
    });
  });

  it("passes authenticated scope, destination, and the same editable draft to the proposal service", async () => {
    const response = await POST(request({
      instruction: "also require final exam",
      clientRequestId: "request-1",
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      currentProposal: {
        originalIntent: "course mail",
        target: { kind: "workflow", view: "fyi" },
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
        summary: "Old summary",
        warnings: []
      }
    }));

    expect(response.status).toBe(200);
    expect(mocks.proposeEmailTriageRule).toHaveBeenCalledWith("user-1", {
      instruction: "also require final exam",
      clientRequestId: "request-1",
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      currentProposal: {
        originalIntent: "course mail",
        target: { kind: "workflow", view: "important" },
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
        summary: "Old summary",
        warnings: []
      }
    });
  });

  it("rejects invalid current groups before invoking the runtime service", async () => {
    const response = await POST(request({
      instruction: "change it",
      clientRequestId: "request-2",
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      currentProposal: { groups: [] }
    }));

    expect(response.status).toBe(400);
    expect(mocks.proposeEmailTriageRule).not.toHaveBeenCalled();
  });

  it("keeps service clarification failures inline-capable with a 422 response", async () => {
    mocks.proposeEmailTriageRule.mockRejectedValue(Object.assign(new Error("Editable conditions could not be produced."), { status: 422 }));

    const response = await POST(request({
      instruction: "course mail",
      clientRequestId: "request-3",
      target: { kind: "workflow", view: "important" }
    }));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: "Editable conditions could not be produced." });
  });
});

