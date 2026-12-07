import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  sendEmailDraft: vi.fn(),
  assertEmailDraftAccountCanSend: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/email-drafts", () => ({
  sendEmailDraft: mocks.sendEmailDraft,
  assertEmailDraftAccountCanSend: mocks.assertEmailDraftAccountCanSend
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.sendEmailDraft.mockReset().mockResolvedValue(undefined);
  mocks.assertEmailDraftAccountCanSend.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/email/drafts/[id]/send", () => {
  it("refuses a read-only account before sending or queueing anything", async () => {
    mocks.assertEmailDraftAccountCanSend.mockRejectedValue(new Error("This Outlook account was connected with read-only access and cannot send."));
    const response = await POST(new Request("http://localhost/api/email/drafts/draft-1/send", { method: "POST", body: JSON.stringify({ scheduledAt: "2026-12-06T00:00:00Z" }) }) as never, {
      params: Promise.resolve({ id: "draft-1" })
    });
    expect(mocks.assertEmailDraftAccountCanSend).toHaveBeenCalledWith("u1", "draft-1");
    expect(mocks.sendEmailDraft).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("read-only") });
  });

  it("defaults successful sends to Waiting", async () => {
    const response = await POST(new Request("http://localhost/api/email/drafts/draft-1/send", { method: "POST" }) as never, {
      params: Promise.resolve({ id: "draft-1" })
    });

    expect(response.status).toBe(200);
    expect(mocks.sendEmailDraft).toHaveBeenCalledWith("u1", "draft-1", { afterSend: "waiting" });
  });

  it("allows the caller to mark the source message done after send", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/drafts/draft-1/send", {
        method: "POST",
        body: JSON.stringify({ afterSend: "done" })
      }) as never,
      { params: Promise.resolve({ id: "draft-1" }) }
    );

    expect(response.status).toBe(200);
    expect(mocks.sendEmailDraft).toHaveBeenCalledWith("u1", "draft-1", { afterSend: "done" });
  });

  it("exposes sanitized send-stage timing for browser performance tooling", async () => {
    mocks.sendEmailDraft.mockResolvedValue({
      timing: { claimMs: 1.2, preparationMs: 3.4, providerMs: 5.6, finalizationMs: 0.8, totalMs: 11 }
    });

    const response = await POST(new Request("http://localhost/api/email/drafts/draft-1/send", { method: "POST" }) as never, {
      params: Promise.resolve({ id: "draft-1" })
    });

    expect(response.headers.get("Server-Timing")).toBe("claim;dur=1.2, prepare;dur=3.4, provider;dur=5.6, finalize;dur=0.8");
  });
  it("returns the recorded successful send time for immediate Sent presentation", async () => {
    mocks.sendEmailDraft.mockResolvedValue({ sentAt: "2026-10-20T01:00:00Z" });
    const response = await POST(new Request("http://localhost/api/email/drafts/draft-1/send", { method: "POST" }) as never, { params: Promise.resolve({ id: "draft-1" }) });
    await expect(response.json()).resolves.toEqual({ ok: true, sentAt: "2026-10-20T01:00:00Z" });
  });});
