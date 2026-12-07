import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  createEmailTriageRuleFromMessage: vi.fn().mockResolvedValue({
    id: "rule-1",
    matchType: "text_contains",
    matchValue: "sponsor inquiry",
    action: "assign_category",
    targetLabelId: "label-1",
    targetLabelName: "Brand deals"
  }),
  listEmailTriageRules: vi.fn().mockResolvedValue([])
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-rules", () => ({
  createEmailTriageRuleFromMessage: mocks.createEmailTriageRuleFromMessage,
  listEmailTriageRules: mocks.listEmailTriageRules
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/email/triage-rules", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("POST /api/email/triage-rules", () => {
  it("creates a user category override rule from explicit text", async () => {
    const response = await POST(makeRequest({
      matchType: "text_contains",
      matchValue: "Sponsor inquiry",
      action: "assign_category",
      targetLabelId: "label-1"
    }));

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      rule: {
        id: "rule-1",
        matchType: "text_contains",
        matchValue: "sponsor inquiry",
        action: "assign_category",
        targetLabelId: "label-1",
        targetLabelName: "Brand deals"
      }
    });
    expect(mocks.createEmailTriageRuleFromMessage).toHaveBeenCalledWith("user-1", null, {
      matchType: "text_contains",
      action: "assign_category",
      matchValue: "Sponsor inquiry",
      targetLabelId: "label-1",
      source: "user_explicit",
      expiresAt: null
    });
  });

  it("requires either a source message or explicit match text", async () => {
    const response = await POST(makeRequest({
      matchType: "subject_contains",
      action: "assign_category",
      targetLabelId: "label-1"
    }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "messageId or matchValue is required." });
  });

  it("accepts the normalized condition and target payload", async () => {
    const response = await POST(makeRequest({
      condition: { type: "authenticated_domain", value: "billing.example" },
      target: { kind: "workflow", view: "important" }
    }));

    expect(response.status).toBe(201);
    expect(mocks.createEmailTriageRuleFromMessage).toHaveBeenCalledWith("user-1", null, {
      matchType: "authenticated_domain",
      target: { kind: "workflow", view: "important" },
      action: undefined,
      matchValue: "billing.example",
      targetLabelId: null,
      source: "user_explicit",
      expiresAt: null
    });
  });

  it("keeps a workflow rule scoped to an active customized category", async () => {
    const response = await POST(makeRequest({
      condition: { type: "subject_contains", value: "urban-analysis-intro" },
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin"
    }));

    expect(response.status).toBe(201);
    expect(mocks.createEmailTriageRuleFromMessage).toHaveBeenCalledWith("user-1", null, {
      matchType: "subject_contains",
      target: { kind: "workflow", view: "important" },
      action: undefined,
      matchValue: "urban-analysis-intro",
      targetLabelId: null,
      scopeLabelId: "label-hollin",
      source: "user_explicit",
      expiresAt: null
    });
  });
});
