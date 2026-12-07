import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const suggestMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const authApiErrorResponseMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  suggestDirectCategoryPolicies: suggestMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: authApiErrorResponseMock
}));

describe("/api/email/labels/[id]/policy/suggestions", () => {
  beforeEach(() => {
    suggestMock.mockReset().mockResolvedValue([{
      kind: "authenticated_domain_family",
      value: "vercel.com",
      matchCount: 3,
      senderExamples: ["notifications@vercel.com"]
    }]);
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
    authApiErrorResponseMock.mockReset().mockReturnValue(undefined);
  });

  it("returns tenant-scoped direct-policy suggestions without message bodies", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy/suggestions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ definition: "All emails from Vercel" })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(200);
    expect(suggestMock).toHaveBeenCalledWith("user-1", "label-1", { definition: "All emails from Vercel" });
    expect(await response.json()).toEqual({ suggestions: [{
      kind: "authenticated_domain_family",
      value: "vercel.com",
      matchCount: 3,
      senderExamples: ["notifications@vercel.com"]
    }] });
  });

  it("requires an authenticated user before reading category evidence", async () => {
    requireAuthenticatedUserMock.mockRejectedValueOnce(new Error("not authenticated"));
    authApiErrorResponseMock.mockReturnValueOnce({ status: 401, body: { error: "not authenticated" } });
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy/suggestions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ definition: "All emails from Vercel" })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(401);
    expect(suggestMock).not.toHaveBeenCalled();
  });
});
