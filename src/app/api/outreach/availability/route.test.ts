import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: true,
  availability: vi.fn(),
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (mocks.authenticated) return { id: "user-1" };
    const error = new Error("Authentication required.");
    error.name = "AuthRequiredError";
    throw error;
  },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.name === "AuthRequiredError"
    ? { status: 401, body: { error: error.message } }
    : undefined,
}));

vi.mock("@/lib/server/opportunity-scout-access", () => ({
  getOpportunityScoutAvailability: mocks.availability,
}));

import { GET } from "./route";

describe("GET /api/outreach/availability", () => {
  beforeEach(() => {
    mocks.authenticated = true;
    mocks.availability.mockReset().mockResolvedValue({ ready: true, status: "ready" });
  });

  it("returns shared readiness to every authenticated user without feature eligibility", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ready: true, status: "ready" });
  });

  it("keeps readiness unavailable to unauthenticated callers", async () => {
    mocks.authenticated = false;
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
  });
});
