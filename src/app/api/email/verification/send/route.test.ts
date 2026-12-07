import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendForwardingVerificationEmailMock = vi.fn();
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
  sendForwardingVerificationEmail: sendForwardingVerificationEmailMock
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

describe("POST /api/email/verification/send", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1", email: "u@x" };
    sendForwardingVerificationEmailMock.mockReset().mockResolvedValue({
      sentMessageId: "msg_1",
      settings: {
        route: {
          agentEmail: "route@example.com",
          routeKey: "route-key",
          forwardingVerified: false,
          verificationToken: "token"
        },
        connectors: []
      }
    });
  });

  it("sends the forwarding verification email for the authenticated user", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sentMessageId: "msg_1",
      route: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token"
      }
    });
    expect(sendForwardingVerificationEmailMock).toHaveBeenCalledWith("u1");
  });

  it("returns 401 when unauthenticated", async () => {
    authState.user = null;
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(sendForwardingVerificationEmailMock).not.toHaveBeenCalled();
  });
});
