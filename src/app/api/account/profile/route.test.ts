import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUserDisplayName: vi.fn(),
  updateUserDisplayName: vi.fn(),
  user: { id: "user-1" } as { id: string } | null
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (mocks.user) return mocks.user;
    const error = new Error("Authentication required.");
    error.name = "AuthRequiredError";
    throw error;
  },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.name === "AuthRequiredError"
    ? { status: 401, body: { error: error.message } }
    : undefined
}));

vi.mock("@/lib/server/workspace-store", () => ({
  getUserDisplayName: mocks.getUserDisplayName,
  updateUserDisplayName: mocks.updateUserDisplayName
}));

import { GET, PATCH } from "./route";

beforeEach(() => {
  mocks.user = { id: "user-1" };
  mocks.getUserDisplayName.mockReset().mockResolvedValue("Wen");
  mocks.updateUserDisplayName.mockReset().mockResolvedValue("Wen");
});

describe("account profile API", () => {
  it("reads only the authenticated user's display name", async () => {
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ displayName: "Wen" });
    expect(mocks.getUserDisplayName).toHaveBeenCalledWith("user-1");
  });

  it("normalizes and saves a valid display name", async () => {
    const response = await PATCH(new NextRequest("http://localhost/api/account/profile", {
      method: "PATCH",
      body: JSON.stringify({ displayName: "  Wen  " })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ displayName: "Wen" });
    expect(mocks.updateUserDisplayName).toHaveBeenCalledWith("user-1", "Wen");
  });

  it("rejects blank and overlong names without writing", async () => {
    const blank = await PATCH(new NextRequest("http://localhost/api/account/profile", {
      method: "PATCH",
      body: JSON.stringify({ displayName: "   " })
    }));
    const tooLong = await PATCH(new NextRequest("http://localhost/api/account/profile", {
      method: "PATCH",
      body: JSON.stringify({ displayName: "x".repeat(101) })
    }));

    expect(blank.status).toBe(400);
    expect(tooLong.status).toBe(400);
    expect(mocks.updateUserDisplayName).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests", async () => {
    mocks.user = null;
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
  });
});
