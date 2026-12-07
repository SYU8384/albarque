import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: true,
  listProjectSummaries: vi.fn(),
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
  listProjectSummaries: mocks.listProjectSummaries,
  listProjects: vi.fn(async () => [{ id: "full-project" }]),
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authenticated = true;
  mocks.listProjectSummaries.mockReset().mockResolvedValue([{ id: "project-1" }]);
});

describe("GET /api/projects", () => {
  it("returns the bounded Project projection for the authenticated user", async () => {
    const response = await GET(new NextRequest("http://localhost/api/projects?summary=1"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ projects: [{ id: "project-1" }] });
    expect(mocks.listProjectSummaries).toHaveBeenCalledWith("user-1");
  });

  it("rejects anonymous reads", async () => {
    mocks.authenticated = false;
    const response = await GET(new NextRequest("http://localhost/api/projects?summary=1"));
    expect(response.status).toBe(401);
    expect(mocks.listProjectSummaries).not.toHaveBeenCalled();
  });
});

it("preserves the full project response for existing callers", async () => {
  const response = await GET(new NextRequest("http://localhost/api/projects"));
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ projects: [{ id: "full-project" }] });
  expect(mocks.listProjectSummaries).not.toHaveBeenCalled();
});
