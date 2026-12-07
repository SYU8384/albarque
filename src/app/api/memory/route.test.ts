vi.mock("@/lib/server/memory-notebook", () => ({ getNotebookState: vi.fn(async () => ({revision:0,groups:[],members:[]})) }));
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  getMemoryDashboard: vi.fn()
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
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/canonical-memory", () => ({
  getMemoryDashboard: mocks.getMemoryDashboard
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.getMemoryDashboard.mockReset().mockResolvedValue({
    memoryAutoMode: "safe",
    sections: [],
    suggestions: [],
    archived: [],
    deleted: [],
    recentlyAdded: [],
    workingNotes: [],
    events: []
  });
});

describe("GET /api/memory", () => {
  it("returns the authenticated user's memory dashboard", async () => {
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      dashboard: { memoryAutoMode: "safe" }
    });
    expect(mocks.getMemoryDashboard).toHaveBeenCalledWith("u1");
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(mocks.getMemoryDashboard).not.toHaveBeenCalled();
  });
});
