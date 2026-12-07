import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const allowReplyMock = vi.hoisted(() => vi.fn().mockResolvedValue({data:null,error:null}));
vi.mock("@/lib/server/supabase-admin", () => ({createSupabaseAdmin:()=>({rpc:allowReplyMock})}));

const generateDraftForEmailMessageMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: (error: unknown) =>
    error instanceof Error && error.name === "AuthRequiredError"
      ? { status: 401, body: { error: error.message } }
      : undefined
}));

vi.mock("@/lib/server/email-drafts", () => ({
  generateDraftForEmailMessage: generateDraftForEmailMessageMock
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

describe("POST /api/email/messages/[id]/draft", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset();
    generateDraftForEmailMessageMock.mockReset();
    allowReplyMock.mockClear();
  });

  it("returns 401 when unauthenticated", async () => {
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/draft", { method: "POST" }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(401);
    expect(generateDraftForEmailMessageMock).not.toHaveBeenCalled();
  });

  it("rejects missing or oversized revision feedback", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1" });
    const { POST } = await import("./route");
    const missing = await POST(
      new Request("http://localhost/api/email/messages/msg-1/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revisionFeedback: " " })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    const oversized = await POST(
      new Request("http://localhost/api/email/messages/msg-1/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revisionFeedback: "x".repeat(4_001) })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(missing.status).toBe(400);
    expect(oversized.status).toBe(400);
    expect(generateDraftForEmailMessageMock).not.toHaveBeenCalled();
  });

  it("passes the current draft and feedback to the authenticated user's revision", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1" });
    generateDraftForEmailMessageMock.mockResolvedValue({ id: "draft-1" });
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentDraft: "Hi [Name],\n\nOriginal reply.",
          revisionFeedback: "Make this warmer."
        })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(200);
    expect(allowReplyMock).toHaveBeenCalledWith("om_approval_allow_reply", {p_user_id:"u1",p_message_id:"msg-1"});
    expect(generateDraftForEmailMessageMock).toHaveBeenCalledWith("u1", "msg-1", {
      instructions: "",
      currentDraft: "Hi [Name],\n\nOriginal reply.",
      revisionFeedback: "Make this warmer."
    });
  });
});
