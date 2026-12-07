import { beforeEach, describe, expect, it, vi } from "vitest";

const getEmailForwardingConfirmationMock = vi.fn();
const authState = vi.hoisted(() => ({
  user: { id: "u1", email: "u@x" } as { id: string; email: string } | null
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));
vi.mock("@/lib/server/email-forwarding", () => ({
  getEmailForwardingConfirmation: getEmailForwardingConfirmationMock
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

describe("GET /api/email/forwarding/confirmation", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1", email: "u@x" };
    getEmailForwardingConfirmationMock.mockReset().mockResolvedValue(null);
  });

  it("returns the Gmail forwarding confirmation for the authenticated user", async () => {
    getEmailForwardingConfirmationMock.mockResolvedValue({
      provider: "gmail",
      receivedAt: "2026-06-09T03:30:00Z",
      subject: "Gmail Forwarding Confirmation",
      code: "123456789"
    });

    const { GET } = await import("./route");
    const response = await GET(new Request("https://albarque.test/api/email/forwarding/confirmation?provider=gmail"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      confirmation: {
        provider: "gmail",
        receivedAt: "2026-06-09T03:30:00Z",
        subject: "Gmail Forwarding Confirmation",
        code: "123456789"
      }
    });
    expect(getEmailForwardingConfirmationMock).toHaveBeenCalledWith("u1", "gmail");
  });

  it("returns null when no provider confirmation has arrived", async () => {
    const { GET } = await import("./route");
    const response = await GET(new Request("https://albarque.test/api/email/forwarding/confirmation?provider=gmail"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ confirmation: null });
  });

  it("returns 401 when unauthenticated", async () => {
    authState.user = null;
    const { GET } = await import("./route");
    const response = await GET(new Request("https://albarque.test/api/email/forwarding/confirmation?provider=gmail"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(getEmailForwardingConfirmationMock).not.toHaveBeenCalled();
  });
});
