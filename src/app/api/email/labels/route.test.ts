import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

vi.mock("@/lib/server/email-triage-label-policy", () => ({
  createEmailLabel: vi.fn().mockImplementation((_userId, input) => ({ id: "label-1", ...input })),
}));

vi.mock("@/lib/server/email-triage-label-store", () => ({
  listEmailLabels: vi.fn(), listInboxCategorySettings: vi.fn()
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

describe("POST /api/email/labels", () => {
  it("honors manual matching while ignoring unrelated legacy advanced controls", async () => {
    const { createEmailLabel } = await import("@/lib/server/email-triage-label-policy");
    const response = await POST(new NextRequest("http://localhost/api/email/labels", {
      method: "POST",
      body: JSON.stringify({
        name: "Clients",
        routingInstructions: "Messages from current clients.",
        applicationMode: "manual",
        defaultPriority: "high",
        isHidden: true,
        isPinned: true
      })
    }));

    expect(response.status).toBe(201);
    expect(createEmailLabel).toHaveBeenCalledWith("user-1", {
      name: "Clients",
      description: "Messages from current clients.",
      routingInstructions: "Messages from current clients.",
      counterexamples: "",
      applicationMode: "manual",
      defaultPriority: null,
      isPinned: false,
      isHidden: false,
      status: "active"
    });
  });

  it("creates an active manual category with only a name and no AI definition", async () => {
    const { createEmailLabel } = await import("@/lib/server/email-triage-label-policy");
    const response = await POST(new NextRequest("http://localhost/api/email/labels", {
      method: "POST", body: JSON.stringify({ name: "Manual", applicationMode: "manual", status: "proposed" })
    }));
    expect(response.status).toBe(201);
    expect(createEmailLabel).toHaveBeenCalledWith("user-1", expect.objectContaining({
      name: "Manual", description: "", routingInstructions: "", applicationMode: "manual", status: "active"
    }));
  });
  it("requires a natural-language category definition", async () => {
    const response = await POST(new NextRequest("http://localhost/api/email/labels", {
      method: "POST",
      body: JSON.stringify({ name: "Clients" })
    }));
    expect(response.status).toBe(400);
  });

  it("creates a proposed category when the client requests the confirm gate", async () => {
    const { createEmailLabel } = await import("@/lib/server/email-triage-label-policy");
    const response = await POST(new NextRequest("http://localhost/api/email/labels", {
      method: "POST",
      body: JSON.stringify({
        name: "Hollin",
        routingInstructions: "Email from hollin.jp",
        status: "proposed"
      })
    }));

    expect(response.status).toBe(201);
    expect(createEmailLabel).toHaveBeenCalledWith("user-1", expect.objectContaining({
      status: "proposed"
    }));
  });

  it("rejects unsupported status values", async () => {
    const response = await POST(new NextRequest("http://localhost/api/email/labels", {
      method: "POST",
      body: JSON.stringify({ name: "Clients", routingInstructions: "x", status: "draft" })
    }));
    expect(response.status).toBe(400);
  });
});

it("loads Inbox settings without waiting for category-manager initialization or policy hydration", async () => {
  const store = await import("@/lib/server/email-triage-label-store");
  vi.mocked(store.listEmailLabels).mockImplementationOnce(() => new Promise(() => {}));
  vi.mocked(store.listInboxCategorySettings).mockResolvedValueOnce([]);
  const response = await Promise.race([
    GET(new NextRequest("http://localhost/api/email/labels?view=inbox-settings")),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Inbox settings blocked on the full category-manager loader")), 100)),
  ]);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ labels: [] });
  expect(store.listInboxCategorySettings).toHaveBeenCalledWith("user-1");
});