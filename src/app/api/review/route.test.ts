import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  listReviewPackets: vi.fn(),
  listApprovalInbox: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: authenticate,
  requireAuthenticatedRequestUser: authenticate,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

async function authenticate() {
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
}

vi.mock("@/lib/server/review-store", () => ({
  listReviewPackets: mocks.listReviewPackets,
  reviewApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.listReviewPackets.mockReset().mockResolvedValue([{ id: "packet-1" }]);
});

describe("GET /api/review", () => {
  it("returns review packets for the authenticated user", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ packets: [{ id: "packet-1" }] });
    expect(mocks.listReviewPackets).toHaveBeenCalledWith("u1");
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(mocks.listReviewPackets).not.toHaveBeenCalled();
  });
});

vi.mock("@/lib/server/approval-inbox-store", () => ({
  listApprovalInbox: mocks.listApprovalInbox,
  approvalError: () => ({ status: 500, body: { error: "Queue failed." } }),
}));

it("uses the same owner-scoped handler for the canonical queue and the legacy alias", async () => {
  mocks.listApprovalInbox.mockClear().mockResolvedValue({ items: [] });
  const request = new NextRequest("https://app.test/api/review?resource=queue&destination=work&view=history&userId=other");
  const response = await GET(request);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ items: [] });
  expect(mocks.listApprovalInbox).toHaveBeenCalledWith("u1", request.nextUrl.searchParams);
  expect(mocks.listReviewPackets).not.toHaveBeenCalled();
  const { GET: alias } = await import("../approvals/route");
  const olderRequest = new NextRequest("https://app.test/api/approvals?destination=work&view=history");
  await expect((await alias(olderRequest)).json()).resolves.toEqual({ items: [] });
  expect(mocks.listApprovalInbox).toHaveBeenLastCalledWith("u1", olderRequest.nextUrl.searchParams);
  mocks.authState.user = null;
  expect((await GET(request)).status).toBe(401);
  expect(mocks.listApprovalInbox).toHaveBeenCalledTimes(2);
});
