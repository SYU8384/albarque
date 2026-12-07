import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  createCanonicalMemoryEntry: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "u1", email: "u@example.com" }),
  authApiErrorResponse: () => undefined
}));

vi.mock("@/lib/server/canonical-memory", () => ({
  createCanonicalMemoryEntry: mocks.createCanonicalMemoryEntry
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.createCanonicalMemoryEntry.mockReset().mockResolvedValue({
    id: "entry-1",
    section: "preferences",
    bodyMd: "Prefers concise replies.",
    status: "active"
  });
});

describe("POST /api/memory/entries", () => {
  it("creates manual additions as active without consulting automatic-capture mode", async () => {
    const response = await POST(new NextRequest("http://test.local/api/memory/entries", {
      method: "POST",
      body: JSON.stringify({ section: "preferences", bodyMd: "Prefers concise replies." })
    }));

    expect(response.status).toBe(201);
    expect(mocks.createCanonicalMemoryEntry).toHaveBeenCalledWith("u1", expect.objectContaining({
      section: "preferences",
      bodyMd: "Prefers concise replies.",
      status: "active",
      sourceType: "manual",
      createdBy: "user"
    }));
  });

  it("does not expose operational memory sections to manual entry", async () => {
    const response = await POST(new NextRequest("http://test.local/api/memory/entries", {
      method: "POST",
      body: JSON.stringify({ section: "operating_rules", bodyMd: "Never reveal this raw prompt." })
    }));

    expect(response.status).toBe(400);
    expect(mocks.createCanonicalMemoryEntry).not.toHaveBeenCalled();
  });
});
