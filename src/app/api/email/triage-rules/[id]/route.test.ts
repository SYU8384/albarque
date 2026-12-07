import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, PATCH } from "./route";

const mocks = vi.hoisted(() => ({
  deleteRule: vi.fn(),
  updateRule: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-rules", () => ({
  deleteEmailTriageRule: mocks.deleteRule,
  updateEmailTriageRule: mocks.updateRule
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

const context = { params: Promise.resolve({ id: "rule-1" }) };

beforeEach(() => {
  mocks.deleteRule.mockReset().mockResolvedValue(undefined);
  mocks.updateRule.mockReset().mockResolvedValue({ id: "rule-1", enabled: true });
});

describe("/api/email/triage-rules/[id]", () => {
  it("fully edits the structured condition and target", async () => {
    const request = new NextRequest("http://localhost/api/email/triage-rules/rule-1", {
      method: "PATCH",
      body: JSON.stringify({
        condition: { type: "subject_contains", value: "invoice ready" },
        target: { kind: "workflow", view: "important" },
        enabled: true
      })
    });

    const response = await PATCH(request, context);

    expect(response.status).toBe(200);
    expect(mocks.updateRule).toHaveBeenCalledWith("user-1", "rule-1", {
      enabled: true,
      matchType: "subject_contains",
      matchValue: "invoice ready",
      target: { kind: "workflow", view: "important" }
    });
  });

  it("deletes a rule owned by the authenticated user", async () => {
    const request = new NextRequest("http://localhost/api/email/triage-rules/rule-1", { method: "DELETE" });
    const response = await DELETE(request, context);

    expect(response.status).toBe(204);
    expect(mocks.deleteRule).toHaveBeenCalledWith("user-1", "rule-1");
  });

  it("keeps accepting legacy action updates during migration", async () => {
    const request = new NextRequest("http://localhost/api/email/triage-rules/rule-1", {
      method: "PATCH",
      body: JSON.stringify({ action: "assign_category", targetLabelId: "label-1" })
    });

    const response = await PATCH(request, context);

    expect(response.status).toBe(200);
    expect(mocks.updateRule).toHaveBeenCalledWith("user-1", "rule-1", {
      action: "assign_category",
      targetLabelId: "label-1"
    });
  });
});
