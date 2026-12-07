import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  approveMemorySuggestion: vi.fn(),
  rejectMemorySuggestion: vi.fn()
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
  approveMemorySuggestion: mocks.approveMemorySuggestion,
  rejectMemorySuggestion: mocks.rejectMemorySuggestion
}));

import { POST as approvePost } from "./approve/route";
import { POST as rejectPost } from "./reject/route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.approveMemorySuggestion.mockReset().mockResolvedValue({ id: "entry-1", status: "active" });
  mocks.rejectMemorySuggestion.mockReset().mockResolvedValue({ id: "entry-1", status: "deleted" });
});

describe("memory suggestion decisions", () => {
  it("approves a suggestion for the authenticated user", async () => {
    const response = await approvePost(new Request("http://test.local"), { params: Promise.resolve({ id: "entry-1" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ entry: { status: "active" } });
    expect(mocks.approveMemorySuggestion).toHaveBeenCalledWith("u1", "entry-1", undefined, undefined);
  });

  it("rejects a suggestion for the authenticated user", async () => {
    const response = await rejectPost(new Request("http://test.local"), { params: Promise.resolve({ id: "entry-1" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ entry: { status: "deleted" } });
    expect(mocks.rejectMemorySuggestion).toHaveBeenCalledWith("u1", "entry-1");
  });
});
