import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const previewMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage-label-policy", () => ({
  previewEmailLabelRecentMatches: previewMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("POST /api/email/labels/[id]/preview", () => {
  beforeEach(() => {
    previewMock.mockReset().mockResolvedValue({ scanned: 3, matched: 1, messages: [] });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("returns a bounded, user-scoped category preview without applying it", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/preview", { method: "POST" }), {
      params: Promise.resolve({ id: "label-1" })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ preview: { scanned: 3, matched: 1, messages: [] } });
    expect(previewMock).toHaveBeenCalledWith("user-1", "label-1");
  });
});
