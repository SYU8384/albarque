import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-label-policy", () => ({
  createEmailLabel: vi.fn().mockResolvedValue({
    id: "label-1",
    name: "Podcast guests",
    slug: "podcast-guests",
    status: "proposed",
    createdBy: "agent"
  })
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/email/labels/propose", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("POST /api/email/labels/propose", () => {
  it("creates a proposed automatic label from only name and definition", async () => {
    const { createEmailLabel } = await import("@/lib/server/email-triage-label-policy");
    const response = await POST(makeRequest({
      name: "Podcast guests",
      definition: "People who want to be a guest on my podcast."
    }));
    expect(response.status).toBe(201);
    const payload = await response.json();
    expect(payload.label.status).toBe("proposed");
    expect(createEmailLabel).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        status: "proposed",
        createdBy: "agent",
        applicationMode: "auto",
        defaultPriority: null,
        isPinned: false,
        description: "People who want to be a guest on my podcast.",
        routingInstructions: "People who want to be a guest on my podcast."
      })
    );
  });

  it("returns 400 when name is missing", async () => {
    const response = await POST(makeRequest({ description: "No name" }));
    expect(response.status).toBe(400);
  });

  it("returns 400 when the definition is missing", async () => {
    const response = await POST(makeRequest({ name: "X" }));
    expect(response.status).toBe(400);
  });
});
