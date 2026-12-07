import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authState = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null
}));

const upsertEmailConnectorMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));
vi.mock("@/lib/server/email-connectors", () => ({
  getEmailSettings: vi.fn(),
  upsertEmailConnector: upsertEmailConnectorMock
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

function postConnector(payload: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/email/connectors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
}

describe("POST /api/email/connectors", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1" };
    upsertEmailConnectorMock.mockReset().mockResolvedValue({ connectors: [] });
  });

  it("rejects gmail SMTP credentials and points to Google sign-in", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      postConnector({
        provider: "gmail",
        fromEmail: "creator@gmail.com",
        smtpUsername: "creator@gmail.com",
        smtpPassword: "abcdefghijklmnop"
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("Google sign-in")
    });
    expect(upsertEmailConnectorMock).not.toHaveBeenCalled();
  });

  it("still accepts outlook SMTP credentials", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      postConnector({
        provider: "outlook",
        fromEmail: "creator@outlook.com",
        smtpUsername: "creator@outlook.com",
        smtpPassword: "password123"
      })
    );

    expect(response.status).toBe(200);
    expect(upsertEmailConnectorMock).toHaveBeenCalledWith("u1", expect.objectContaining({ provider: "outlook" }));
  });
});
