import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1" } as { id: string } | null },
  getInboxUnreadCounts: vi.fn(),
  getInboxCountBundle: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.message === "Authentication required."
    ? { status: 401, body: { error: error.message } }
    : undefined
}));

vi.mock("@/lib/server/email-inbox-projection", () => ({
  getInboxUnreadCounts: mocks.getInboxUnreadCounts
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

vi.mock("@/lib/server/email-inbox-counts", () => ({
  getInboxCountBundle: mocks.getInboxCountBundle
}));
import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1" };
  mocks.getInboxCountBundle.mockReset().mockResolvedValue({counts: {}, unreadCounts: {important: 2}, hasPinned: false, hasUnpinned: true});
  mocks.getInboxUnreadCounts.mockReset().mockResolvedValue({
    suggestions: 3,
    important: 4,
    waiting: 5,
    fyi: 6,
    done: 7,
    spam: 8,
    trash: 9
  });
});

describe("GET /api/email/inbox/counts", () => {
  it("returns a scoped bundle with matching account, category, and search filters", async () => {
    const accountId = "11111111-1111-4111-8111-111111111111";
    const response = await GET(new NextRequest(`http://localhost?bundle=true&workflow=important&category=research&priority=high&flag=vip&flagged=true&q=paper&accountId=${accountId}`));
    expect(response.status).toBe(200);
    expect(mocks.getInboxCountBundle).toHaveBeenCalledWith("u1", {
      accountId, workflows: ["important"], label: ["research"], priority: "high",
      flag: "vip", flagged: true, query: "paper", includeOutgoing: undefined
    });
    expect(await response.json()).toMatchObject({unreadCounts: {important: 2}});
    expect(response.headers.get("Server-Timing")).toContain("inbox-counts;dur=");
    expect(mocks.getInboxUnreadCounts).not.toHaveBeenCalled();
  });

  it.each(["workflow=invalid", "accountId=invalid", "priority=urgent", "flag=invalid"])(
    "rejects invalid bundle scope %s", async (scope) => {
      const response = await GET(new NextRequest(`http://localhost?bundle=true&${scope}`));
      expect(response.status).toBe(400);
      expect(mocks.getInboxCountBundle).not.toHaveBeenCalled();
    }
  );

  it("does not read bundles without authentication", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost?bundle=true"));
    expect(response.status).toBe(401);
    expect(mocks.getInboxCountBundle).not.toHaveBeenCalled();
  });

  it("returns exact unread workflow counts for the authenticated user", async () => {
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    expect(mocks.getInboxUnreadCounts).toHaveBeenCalledWith("u1");
    expect(await response.json()).toMatchObject({ unreadCounts: { suggestions: 3, important: 4, fyi: 6 } });
  });

  it("returns 401 without an authenticated user", async () => {
    mocks.authState.user = null;

    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(401);
    expect(mocks.getInboxUnreadCounts).not.toHaveBeenCalled();
  });
});
