import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  startPreview: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-rules", () => ({
  startEmailTriageRuleSetRecentPreview: mocks.startPreview
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

describe("POST /api/email/triage-rule-sets/preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.startPreview.mockResolvedValue({ id: "preview-1", status: "pending", total: 2, completed: 0, matched: 0, failed: 0 });
  });

  it("starts a durable preview for the authenticated user's current draft", async () => {
    const response = await POST(new NextRequest("http://localhost/api/email/triage-rule-sets/preview", {
      method: "POST",
      body: JSON.stringify({
        scopeLabelId: "label-1",
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }]
      })
    }));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ preview: { id: "preview-1", status: "pending", total: 2 } });
    expect(mocks.startPreview).toHaveBeenCalledWith("user-1", {
      scopeLabelId: "label-1",
      groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }]
    });
  });
  it("passes the selected category to meaning previews and rejects malformed targets", async () => {
    const groups = [{ conditions: [{ matchType: "semantic_matches", matchValue: "Waseda University" }] }];
    const post = (target: unknown) => POST(new NextRequest("http://localhost/api/email/triage-rule-sets/preview", {
      method: "POST", body: JSON.stringify({ target, groups })
    }));
    const target = { kind: "category", labelId: "school" };
    expect((await post(target)).status).toBe(202);
    expect(mocks.startPreview).toHaveBeenCalledWith("user-1", { target, groups });
    expect((await post({ kind: "category" })).status).toBe(400);
    expect(mocks.startPreview).toHaveBeenCalledOnce();
  });
  it("preserves the durable response shape for an immediately completed unscoped check", async () => {
    mocks.startPreview.mockResolvedValue({ id: "preview-fast", status: "succeeded", total: 0, completed: 0, matched: 0, failed: 0 });
    const response = await POST(new NextRequest("http://localhost/api/email/triage-rule-sets/preview", { method: "POST", body: JSON.stringify({ groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "teacher@hollin.jp" }] }] }) }));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ preview: { id: "preview-fast", status: "succeeded", total: 0, completed: 0, matched: 0, failed: 0 } });
  });

});
