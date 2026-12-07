import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  createEmailTriageRuleSet: vi.fn(),
  listEmailTriageRuleSets: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-rules", () => ({
  createEmailTriageRuleSet: mocks.createEmailTriageRuleSet,
  listEmailTriageRuleSets: mocks.listEmailTriageRuleSets
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

function request(body: unknown) {
  return new NextRequest("http://localhost/api/email/triage-rule-sets", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("/api/email/triage-rule-sets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listEmailTriageRuleSets.mockResolvedValue([]);
    mocks.createEmailTriageRuleSet.mockImplementation(async (_userId, input) => ({
      id: "set-1",
      source: "user_explicit",
      enabled: true,
      matchCount: 0,
      ...input
    }));
  });

  it("lists only the authenticated user's grouped rules", async () => {
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    expect(mocks.listEmailTriageRuleSets).toHaveBeenCalledWith("user-1");
  });

  it("persists category scope, destination, and AND/OR groups together", async () => {
    const response = await POST(request({
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      originalIntent: "都市分析入門 mail is important",
      groups: [
        { conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }, { matchType: "authenticated_domain", matchValue: "hollin.jp" }] },
        { conditions: [{ matchType: "text_contains", matchValue: "都市分析入門" }] }
      ]
    }));

    expect(response.status).toBe(201);
    expect(mocks.createEmailTriageRuleSet).toHaveBeenCalledWith("user-1", {
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      originalIntent: "都市分析入門 mail is important",
      groups: [
        { conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }, { matchType: "authenticated_domain", matchValue: "hollin.jp" }] },
        { conditions: [{ matchType: "text_contains", matchValue: "都市分析入門" }] }
      ]
    });
  });

  it("rejects unsupported group counts before storage", async () => {
    const response = await POST(request({
      target: { kind: "workflow", view: "important" },
      scopeLabelId: "label-hollin",
      groups: Array.from({ length: 4 }, () => ({ conditions: [{ matchType: "subject_contains", matchValue: "course" }] }))
    }));

    expect(response.status).toBe(400);
    expect(mocks.createEmailTriageRuleSet).not.toHaveBeenCalled();
  });
  it.each([undefined, "suggestions", "important"])("persists an additive category effect with optional workflow %s", async (workflowView) => {
    const target = { kind: "category", labelId: "label-hollin", ...(workflowView ? { workflowView } : {}) };
    const response = await POST(request({ target, groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "wenlinalt@gmail.com" }] }] }));
    expect(response.status).toBe(201);
    expect(mocks.createEmailTriageRuleSet).toHaveBeenCalledWith("user-1", expect.objectContaining({ target }));
    expect(mocks.createEmailTriageRuleSet.mock.calls[0][1].scopeLabelId).toBeUndefined();
  });

  it.each([
    { kind: "category", labelId: "label-hollin", workflowView: "invalid" },
    { kind: "category", labelId: "label-hollin", workflowView: null },
    { kind: "workflow", view: "important", workflowView: "suggestions" },
  ])("rejects malformed or misplaced workflow overrides", async (target) => {
    const response = await POST(request({ target, groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "wenlinalt@gmail.com" }] }] }));
    expect(response.status).toBe(400);
    expect(mocks.createEmailTriageRuleSet).not.toHaveBeenCalled();
  });

});

