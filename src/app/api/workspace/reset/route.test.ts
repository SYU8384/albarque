import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  resetWorkspace: vi.fn()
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

vi.mock("@/lib/server/workspace-store", () => ({
  resetWorkspaceForUser: mocks.resetWorkspace
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.resetWorkspace.mockReset().mockResolvedValue({ onboardingComplete: false });
});

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/workspace/reset", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("POST /api/workspace/reset", () => {
  it("requires the exact DELETE confirmation payload", async () => {
    const wrongValue = await POST(makeRequest({ confirm: "delete" }));
    expect(wrongValue.status).toBe(400);

    const extraField = await POST(makeRequest({ confirm: "DELETE", keep: "notes" }));
    expect(extraField.status).toBe(400);

    const arrayPayload = await POST(makeRequest(["DELETE"]));
    expect(arrayPayload.status).toBe(400);

    const nullPayload = await POST(makeRequest(null));
    expect(nullPayload.status).toBe(400);

    expect(mocks.resetWorkspace).not.toHaveBeenCalled();
  });

  it("resets the authenticated user's workspace when confirmation is exact", async () => {
    const response = await POST(makeRequest({ confirm: "DELETE" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ workspace: { onboardingComplete: false } });
    expect(mocks.resetWorkspace).toHaveBeenCalledWith("u1");
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await POST(makeRequest({ confirm: "DELETE" }));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(mocks.resetWorkspace).not.toHaveBeenCalled();
  });
});
