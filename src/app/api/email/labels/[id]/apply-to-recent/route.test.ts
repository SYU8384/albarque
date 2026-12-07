import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const enqueueEmailLabelPolicyJobsMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage-label-policy", () => ({
  enqueueEmailLabelPolicyJobs: enqueueEmailLabelPolicyJobsMock
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("POST /api/email/labels/[id]/apply-to-recent", () => {
  beforeEach(() => {
    vi.resetModules();
    enqueueEmailLabelPolicyJobsMock.mockReset().mockResolvedValue({ enqueued: 3 });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("enqueues label policy jobs and returns the count", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new NextRequest("http://localhost/api/email/labels/label-1/apply-to-recent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ windowDays: 14, limit: 50 })
      }),
      { params: Promise.resolve({ id: "label-1" }) }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ enqueued: 3 });
    expect(enqueueEmailLabelPolicyJobsMock).toHaveBeenCalledWith("user-1", "label-1", {
      windowDays: 14,
      limit: 50
    });
  });
});
