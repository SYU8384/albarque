import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const proposeMock = vi.hoisted(() => vi.fn());
const listMock = vi.hoisted(() => vi.fn());
const requireUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-label-refinements", () => ({
  proposeEmailLabelRefinement: proposeMock,
  listPendingEmailLabelRefinements: listMock,
  emailLabelRefinementErrorStatus: (error: { status?: number }) => error.status
}));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: requireUserMock, authApiErrorResponse: () => undefined }));

describe("/api/email/labels/[id]/refinements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1" });
    proposeMock.mockResolvedValue({ id: "proposal-1", status: "pending" });
    listMock.mockResolvedValue([{ id: "proposal-1", status: "pending" }]);
  });

  it("uses the authenticated tenant and forwards only the correction request", async () => {
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/email/labels/label-1/refinements", {
      method: "POST",
      body: JSON.stringify({ instruction: "Exclude alumni", sourceMessageId: "message-1", clientRequestId: "request-1", category: { id: "untrusted" } })
    });
    const response = await POST(request, { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(201);
    expect(proposeMock).toHaveBeenCalledWith("user-1", "label-1", {
      instruction: "Exclude alumni", sourceMessageId: "message-1", clientRequestId: "request-1"
    });
  });

  it("returns 422 for an ambiguous refinement without mutating", async () => {
    const { POST } = await import("./route");
    proposeMock.mockRejectedValue(Object.assign(new Error("Which sender?"), { status: 422 }));
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/refinements", {
      method: "POST", body: JSON.stringify({ instruction: "Fix it", clientRequestId: "request-1" })
    }), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "Which sender?" });
  });

  it("lists only pending proposals for the authenticated tenant", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/labels/label-1/refinements?status=pending"), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    expect(listMock).toHaveBeenCalledWith("user-1", "label-1");
  });
});
