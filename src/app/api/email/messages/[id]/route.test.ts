import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  getInboxMessageBody: vi.fn(),
  getInboxMessageDetail: vi.fn()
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

vi.mock("@/lib/server/email-inbox-projection", () => ({
  getInboxMessageBody: mocks.getInboxMessageBody,
  getInboxMessageDetail: mocks.getInboxMessageDetail
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.getInboxMessageBody.mockReset();
  mocks.getInboxMessageDetail.mockReset().mockResolvedValue({
    id: "msg-1",
    subject: "Long email",
    bodyText: "Line one\n\nLine two",
    thread: []
  });
});

describe("GET /api/email/messages/[id]", () => {
  it("returns one full message detail with no-store caching", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1"), {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      message: {
        id: "msg-1",
        subject: "Long email",
        bodyText: "Line one\n\nLine two",
        thread: []
      }
    });
    expect(mocks.getInboxMessageDetail).toHaveBeenCalledWith("u1", "msg-1", { allowRemoteImages: "auto" });
  });

  it("keeps allowing normal remote images when the legacy show-images option is passed", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1?images=show"), {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(200);
    expect(mocks.getInboxMessageDetail).toHaveBeenCalledWith("u1", "msg-1", { allowRemoteImages: true });
  });

  it("passes the hide-images option to message detail loading", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1?images=hide"), {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(200);
    expect(mocks.getInboxMessageDetail).toHaveBeenCalledWith("u1", "msg-1", { allowRemoteImages: false });
  });

  it("returns only the body without loading conversation detail", async () => {
    const body = { bodyText: "Hello", bodyHtml: "<b>Hello</b>", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 };
    mocks.getInboxMessageBody.mockResolvedValue(body);
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1?view=body&images=hide"), {
      params: Promise.resolve({ id: "msg-1" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ message: body });
    expect(mocks.getInboxMessageBody).toHaveBeenCalledWith("u1", "msg-1", { allowRemoteImages: false });
    expect(mocks.getInboxMessageDetail).not.toHaveBeenCalled();
  });

  it.each(["", "?view=body"])("requires authentication for the message route (%s)", async (query) => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost/api/email/messages/msg-1" + query), {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(401);
    expect(mocks.getInboxMessageBody).not.toHaveBeenCalled();
    expect(mocks.getInboxMessageDetail).not.toHaveBeenCalled();
  });
});
