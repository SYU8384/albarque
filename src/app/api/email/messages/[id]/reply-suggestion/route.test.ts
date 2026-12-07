import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const suggestReplyCompletionForEmailMessageMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "AuthRequiredError") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/email-drafts", () => ({
  suggestReplyCompletionForEmailMessage: suggestReplyCompletionForEmailMessageMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

class AuthRequiredError extends Error {
  constructor() {
    super("Authentication required.");
    this.name = "AuthRequiredError";
  }
}

describe("POST /api/email/messages/[id]/reply-suggestion", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset();
    suggestReplyCompletionForEmailMessageMock.mockReset();
  });

  it("returns 401 when unauthenticated", async () => {
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/reply-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentText: "Hi" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(res.status).toBe(401);
    expect(suggestReplyCompletionForEmailMessageMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the current draft text exceeds the size limit", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/reply-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentText: "x".repeat(20_001) })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(res.status).toBe(400);
    expect(suggestReplyCompletionForEmailMessageMock).not.toHaveBeenCalled();
  });

  it("returns a non-persisted reply suggestion for the authenticated user", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    suggestReplyCompletionForEmailMessageMock.mockResolvedValue({ suggestion: "Thanks for the context." });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/reply-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentText: "Hi Wen," })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ suggestion: "Thanks for the context." });
    expect(suggestReplyCompletionForEmailMessageMock).toHaveBeenCalledWith("u1", "msg-1", "Hi Wen,");
  });
});
