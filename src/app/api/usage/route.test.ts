import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ requireAuthenticatedUser: vi.fn(), getAiUsage: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.name === "AuthRequiredError" ? { status: 401, body: { error: error.message } } : undefined,
}));
vi.mock("@/lib/server/ai-usage", async (original) => ({ ...(await original<typeof import("@/lib/server/ai-usage")>()), getAiUsage: mocks.getAiUsage }));

import { GET } from "./route";

describe("/api/usage", () => {
  beforeEach(() => {
    mocks.requireAuthenticatedUser.mockReset().mockResolvedValue({ id: "user-1" });
    mocks.getAiUsage.mockReset().mockResolvedValue({ days: 7, totals: { calls: 0 } });
  });

  it("returns the signed-in user's usage for the chosen period", async () => {
    const response = await GET(new NextRequest("http://localhost/api/usage?days=7"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ usage: { days: 7, totals: { calls: 0 } } });
    expect(mocks.getAiUsage).toHaveBeenCalledWith("user-1", 7);
  });

  it("uses 30 days for an unknown period", async () => {
    await GET(new NextRequest("http://localhost/api/usage?days=2"));
    expect(mocks.getAiUsage).toHaveBeenCalledWith("user-1", 30);
  });

  it("refuses a signed-out request", async () => {
    const error = new Error("Authentication required."); error.name = "AuthRequiredError";
    mocks.requireAuthenticatedUser.mockRejectedValue(error);
    const response = await GET(new NextRequest("http://localhost/api/usage"));
    expect(response.status).toBe(401);
    expect(mocks.getAiUsage).not.toHaveBeenCalled();
  });
});
