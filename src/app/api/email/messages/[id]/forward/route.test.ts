import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  forwardEmailMessage: vi.fn(),
  saveForwardDraft: vi.fn(),
  user: { id: "user-1", email: "user@example.com" } as { id: string; email: string } | null
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.user;
  },
  authApiErrorResponse: (error: unknown) =>
    error instanceof Error && error.name === "AuthRequiredError"
      ? { status: 401, body: { error: error.message } }
      : undefined
}));

vi.mock("@/lib/server/email-drafts", () => ({
  forwardEmailMessage: mocks.forwardEmailMessage,
  savePendingEmailDraftFromForward: mocks.saveForwardDraft
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.user = { id: "user-1", email: "user@example.com" };
  mocks.saveForwardDraft.mockReset().mockResolvedValue({ id: "draft-1", draftKind: "forward", state: "draft" });
  mocks.forwardEmailMessage.mockReset().mockResolvedValue({ timing: { totalMs: 12.5 } });
});

describe("POST /api/email/messages/[id]/forward", () => {
  it("sends the user-confirmed forward immediately", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/message-1/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toEmails: ["recipient@example.com", "second@example.com"],
          ccEmails: ["copy@example.com"],
          bccEmails: ["private@example.com"],
          note: "Updatesr review.",
          composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" }
        })
      }) as never,
      { params: Promise.resolve({ id: "message-1" }) }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.forwardEmailMessage).toHaveBeenCalledWith({
      userId: "user-1",
      messageId: "message-1",
      toEmails: ["recipient@example.com", "second@example.com"],
      ccEmails: ["copy@example.com"],
      bccEmails: ["private@example.com"],
      note: "Updatesr review.",
      composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" }
    });
  });

  it("keeps accepting the legacy single-recipient field", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/message-1/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toEmail: "recipient@example.com" })
      }) as never,
      { params: Promise.resolve({ id: "message-1" }) }
    );

    expect(response.status).toBe(200);
    expect(mocks.forwardEmailMessage).toHaveBeenCalledWith({
      userId: "user-1",
      messageId: "message-1",
      toEmails: ["recipient@example.com"],
      ccEmails: [],
      bccEmails: [],
      note: undefined,
      composeSignature: undefined
    });
  });

  it("saves a forward without a recipient and never sends it", async () => {
    const response = await POST(new Request("http://localhost/api/email/messages/message-1/forward", {
      method: "POST",
      body: JSON.stringify({ note: "For review.", saveDraft: true, expectedUpdatedAt: "version-1" }),
    }) as never, { params: Promise.resolve({ id: "message-1" }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ draft: { id: "draft-1", draftKind: "forward", state: "draft" } });
    expect(mocks.saveForwardDraft).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1", messageId: "message-1", allowMissingRecipient: true, toEmails: [],
      note: "For review.", expectedUpdatedAt: "version-1",
    }));
    expect(mocks.forwardEmailMessage).not.toHaveBeenCalled();
  });

  it("requires a recipient before sending", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/message-1/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "Updatesr review." })
      }) as never,
      { params: Promise.resolve({ id: "message-1" }) }
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Forward requires a recipient." });
    expect(mocks.forwardEmailMessage).not.toHaveBeenCalled();
  });
});
