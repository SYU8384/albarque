import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const activateMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({ activateCategoryInterpretation: activateMock }));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("POST /api/email/labels/[id]/policy/activate", () => {
  beforeEach(() => {
    activateMock.mockReset().mockResolvedValue({
      version: { id: "version-1", status: "active" },
      label: { id: "label-1", activePolicyVersionId: "version-1", pendingPolicyVersionId: undefined }
    });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("atomically activates only the requested user-owned version", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId: "version-1" })
    }), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    expect(activateMock).toHaveBeenCalledWith("user-1", "label-1", "version-1");
    expect(await response.json()).toMatchObject({
      version: { id: "version-1", status: "active" },
      label: { activePolicyVersionId: "version-1" }
    });
  });
});
