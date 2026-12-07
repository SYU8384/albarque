import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  updateCanonicalMemoryEntry: vi.fn()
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
  updateCanonicalMemoryEntry: mocks.updateCanonicalMemoryEntry
}));

import { PATCH } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.updateCanonicalMemoryEntry.mockReset().mockResolvedValue({
    id: "entry-1",
    bodyMd: "Updated memory",
    section: "preferences",
    status: "active"
  });
});

describe("PATCH /api/memory/entries/:id", () => {
  it("updates editable memory fields for the authenticated user", async () => {
    const request = new NextRequest("http://test.local/api/memory/entries/entry-1", {
      method: "PATCH",
      body: JSON.stringify({
        bodyMd: "Updated memory",
        section: "preferences",
        status: "archived"
      })
    });
    const response = await PATCH(request, { params: Promise.resolve({ id: "entry-1" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ entry: { id: "entry-1" } });
    expect(mocks.updateCanonicalMemoryEntry).toHaveBeenCalledWith("u1", "entry-1", {
      bodyMd: "Updated memory",
      section: "preferences",
      status: "archived"
    });
  });
});
