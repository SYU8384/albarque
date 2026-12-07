import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (callback: () => void | Promise<void>) => callback()
}));

const startMock = vi.hoisted(() => vi.fn());
const directStartMock = vi.hoisted(() => vi.fn());
const readMock = vi.hoisted(() => vi.fn());
const cancelMock = vi.hoisted(() => vi.fn());
const advanceMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  startOrReplaceCategoryInterpretation: startMock,
  startDirectCategoryInterpretation: directStartMock,
  readCategoryInterpretation: readMock,
  cancelCategoryInterpretation: cancelMock,
  advanceCategoryInterpretation: advanceMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("/api/email/labels/[id]/policy", () => {
  beforeEach(() => {
    startMock.mockReset().mockResolvedValue({ id: "version-1", status: "compiling" });
    directStartMock.mockReset().mockResolvedValue({ id: "version-direct", status: "previewing" });
    readMock.mockReset().mockResolvedValue({ version: { id: "version-1", status: "ready" }, messages: [] });
    cancelMock.mockReset().mockResolvedValue({ id: "label-1", pendingPolicyVersionId: undefined });
    advanceMock.mockReset().mockResolvedValue(undefined);
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("creates a user-scoped pending interpretation without activating it", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ definition: "Mail from example.edu", counterexamples: "Alumni promotions" })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(202);
    expect(response.headers.get("server-timing")).toMatch(/category-policy-enqueue;dur=\d+/);
    expect(startMock).toHaveBeenCalledWith("user-1", "label-1", {
      definition: "Mail from example.edu",
      counterexamples: "Alumni promotions",
      expectedPendingVersionId: undefined
    });
  });

  it("starts a direct deterministic policy without enqueueing an AI compile", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definition: "GitHub mail",
        expectedPendingVersionId: "pending-old",
        directPolicy: { kind: "authenticated_domain_family", value: "github.com" }
      })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(202);
    expect(directStartMock).toHaveBeenCalledWith("user-1", "label-1", {
      definition: "GitHub mail",
      counterexamples: undefined,
      expectedPendingVersionId: "pending-old",
      directPolicy: { kind: "authenticated_domain_family", value: "github.com" }
    });
    expect(startMock).not.toHaveBeenCalled();
  });

  it("forwards an expected pending version so a stale replacement cannot supersede newer work", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/labels/label-1/policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ definition: "Updated instructions", expectedPendingVersionId: "pending-old" })
    }), { params: Promise.resolve({ id: "label-1" }) });

    expect(response.status).toBe(202);
    expect(startMock).toHaveBeenCalledWith("user-1", "label-1", {
      definition: "Updated instructions",
      counterexamples: undefined,
      expectedPendingVersionId: "pending-old"
    });
  });

  it("requires an explicit version when polling", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/labels/label-1/policy"), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(400);
    expect(readMock).not.toHaveBeenCalled();
  });

  it("does not drive worker progress while the version is still compiling", async () => {
    readMock.mockResolvedValueOnce({
      version: { id: "version-1", status: "compiling", previewStatus: "pending" },
      messages: []
    });
    const { GET } = await import("./route");

    const response = await GET(new NextRequest("http://localhost/api/email/labels/label-1/policy?versionId=version-1"), {
      params: Promise.resolve({ id: "label-1" })
    });

    expect(response.status).toBe(200);
    expect(advanceMock).not.toHaveBeenCalled();
  });

  it("drives preview drain from browser polling so view-only sessions advance", async () => {
    readMock.mockResolvedValueOnce({
      version: { id: "version-1", status: "previewing", previewStatus: "running" },
      messages: [],
      lifecycleState: "preview"
    });
    const { GET } = await import("./route");

    const response = await GET(new NextRequest("http://localhost/api/email/labels/label-1/policy?versionId=version-1"), {
      params: Promise.resolve({ id: "label-1" })
    });

    expect(response.status).toBe(200);
    expect(advanceMock).toHaveBeenCalledWith("label-1", "version-1");
  });

  it("returns the refreshed category after cancelling the exact pending version", async () => {
    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest("http://localhost/api/email/labels/label-1/policy", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId: "version-1" })
    }), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    expect(cancelMock).toHaveBeenCalledWith("user-1", "label-1", "version-1");
    expect(await response.json()).toMatchObject({ cancelled: true, label: { id: "label-1" } });
  });
});
