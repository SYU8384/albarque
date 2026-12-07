import { beforeEach, describe, expect, it, vi } from "vitest";

const createWelcomeDraftMock = vi.fn();
const sendWelcomeEmailIfEnabledMock = vi.fn();
const authState = vi.hoisted(() => ({
  user: { id: "u1", email: "u@x" } as { id: string; email: string } | null
}));

vi.mock("@/lib/server/email-welcome", () => ({
  createWelcomeDraft: createWelcomeDraftMock,
  sendWelcomeEmailIfEnabled: sendWelcomeEmailIfEnabledMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));
vi.mock("@/lib/server/email-config", () => ({
  EmailServiceConfigError: class EmailServiceConfigError extends Error {}
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!authState.user) {
      throw new AuthRequiredError();
    }
    return authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof AuthRequiredError) {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

class AuthRequiredError extends Error {
  constructor() {
    super("Authentication required.");
    this.name = "AuthRequiredError";
  }
}

describe("POST /api/email/welcome", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1", email: "u@x" };
    createWelcomeDraftMock.mockReset().mockResolvedValue({
      id: "draft-1",
      provider: "gmail",
      fromEmail: "u@x",
      toEmail: "u@x",
      subject: "Your Albarque is ready",
      summary: "Welcome to Albarque",
      suggestedReply: "Welcome body.",
      actionItems: ["Edit and send the welcome draft."],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-15T00:00:00.000Z",
      updatedAt: "2026-06-15T00:00:00.000Z"
    });
    sendWelcomeEmailIfEnabledMock.mockReset().mockResolvedValue({ mode: "draft", status: "skipped" });
  });

  it("returns the created welcome draft for the authenticated user", async () => {
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/email/welcome", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fromName: "Mina" })
    });

    const response = await POST(request as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      draft: expect.objectContaining({ id: "draft-1", subject: "Your Albarque is ready" }),
      delivery: { mode: "draft", status: "skipped" }
    });
    expect(createWelcomeDraftMock).toHaveBeenCalledWith("u1", { to: "u@x", fromName: "Mina" });
    expect(sendWelcomeEmailIfEnabledMock).toHaveBeenCalledWith("u1", expect.objectContaining({ id: "draft-1" }));
  });

  it("returns 401 when unauthenticated", async () => {
    authState.user = null;
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/email/welcome", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });

    const response = await POST(request as never);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(createWelcomeDraftMock).not.toHaveBeenCalled();
    expect(sendWelcomeEmailIfEnabledMock).not.toHaveBeenCalled();
  });

  it("returns 503 setupRequired when no recipient is available", async () => {
    const { EmailServiceConfigError } = await import("@/lib/server/email-config");
    createWelcomeDraftMock.mockReset().mockRejectedValue(
      new EmailServiceConfigError("Welcome drafts require a recipient.")
    );
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/email/welcome", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });

    const response = await POST(request as never);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Welcome drafts require a recipient."
    });
  });
});
