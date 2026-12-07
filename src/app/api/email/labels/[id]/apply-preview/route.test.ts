import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const applyMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage-label-policy", () => ({
  applyEmailLabelRecentPreview: applyMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("POST /api/email/labels/[id]/apply-preview", () => {
  beforeEach(() => {
    applyMock.mockReset().mockResolvedValue({ applied: 1, appliedMessageIds: ["message-1"], skipped: 0 });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("applies only the selected, previewed message IDs", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/apply-preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageIds: ["message-1"], definition: "Client mail" })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ result: { applied: 1, appliedMessageIds: ["message-1"], skipped: 0 } });
    expect(applyMock).toHaveBeenCalledWith("user-1", "label-1", ["message-1"], "Client mail");
  });

  it("rejects an unversioned preview application", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/apply-preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageIds: ["message-1"] })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(400);
    expect(applyMock).not.toHaveBeenCalled();
  });
});
