import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: true,
  listTodayProjects: vi.fn(),
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authenticated) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return { id: "user-1", email: "user@example.test" };
  },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.message === "Authentication required."
    ? { status: 401, body: { error: error.message } }
    : undefined,
}));

vi.mock("@/lib/server/workspace-domain-store", () => ({
  listTodayProjects: mocks.listTodayProjects,
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authenticated = true;
  mocks.listTodayProjects.mockReset().mockResolvedValue([{ id: "project-1" }]);
});

describe("GET /api/projects/attention", () => {
  it("returns the bounded Project projection for the authenticated user", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ projects: [{ id: "project-1" }] });
    expect(mocks.listTodayProjects).toHaveBeenCalledWith("user-1");
  });

  it("rejects anonymous reads", async () => {
    mocks.authenticated = false;
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(401);
    expect(mocks.listTodayProjects).not.toHaveBeenCalled();
  });
});
