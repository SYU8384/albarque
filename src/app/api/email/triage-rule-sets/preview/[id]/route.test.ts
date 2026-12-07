import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({ getPreview: vi.fn() }));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));
vi.mock("@/lib/server/email-triage-rules", () => ({
  getEmailTriageRuleSetRecentPreview: mocks.getPreview
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

describe("GET /api/email/triage-rule-sets/preview/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPreview.mockResolvedValue({ id: "preview-1", status: "running", total: 2, completed: 1, matched: 1, failed: 0 });
  });

  it("returns only the authenticated user's preview progress", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/triage-rule-sets/preview/preview-1"), { params: Promise.resolve({ id: "preview-1" }) });

    expect(response.status).toBe(200);
    expect(mocks.getPreview).toHaveBeenCalledWith("user-1", "preview-1");
    expect(await response.json()).toMatchObject({ preview: { completed: 1, matched: 1 } });
  });
});
