import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  maybeSingle: vi.fn(),
  update: vi.fn(),
  mirrorAccountMessageAction: vi.fn(),
  afterCallbacks: [] as Array<() => Promise<void>>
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

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (callback: () => Promise<void>) => mocks.afterCallbacks.push(callback)
}));

vi.mock("@/lib/server/mail-actions", () => ({
  mirrorAccountMessageAction: mocks.mirrorAccountMessageAction
}));

vi.mock("@/lib/server/email-drafts", () => ({}));
vi.mock("@/lib/server/email-conversation", () => ({}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        is: () => query,
        update: (values: unknown) => { mocks.update(values); return query; },
        maybeSingle: mocks.maybeSingle
      };
      return query;
    }
  })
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
  mocks.afterCallbacks.length = 0;
  mocks.mirrorAccountMessageAction.mockReset();
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
  mocks.update.mockReset();
  mocks.maybeSingle.mockReset().mockResolvedValue({
    data: { id: "msg-1", opened_at: "2026-07-02T00:00:00.000Z" }, error: null
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/email/messages/[id]/open", () => {
  it("marks a message opened for the authenticated user", async () => {
    const response = await POST(new Request("http://localhost/api/email/messages/msg-1/open") as never, {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ openedAt: "2026-07-02T00:00:00.000Z" });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });

  it("acknowledges the local read before attempting a failing provider write", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    const openedAt = "2026-07-02T00:00:00.000Z";
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { id: "msg-1", opened_at: null }, error: null })
      .mockResolvedValueOnce({ data: { opened_at: openedAt }, error: null });
    mocks.mirrorAccountMessageAction.mockRejectedValue(new Error("Mailbox busy"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await POST(new Request("http://localhost/api/email/messages/msg-1/open") as never, {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ openedAt });
    expect(mocks.update).toHaveBeenCalledWith({ opened_at: expect.any(String) });
    expect(mocks.mirrorAccountMessageAction).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(1);
    await expect(mocks.afterCallbacks[0]!()).resolves.toBeUndefined();
    expect(mocks.mirrorAccountMessageAction).toHaveBeenCalledWith("u1", "msg-1", "read", { expectedOpenedAt: openedAt });
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await POST(new Request("http://localhost/api/email/messages/msg-1/open") as never, {
      params: Promise.resolve({ id: "msg-1" })
    });

    expect(response.status).toBe(401);
    expect(mocks.maybeSingle).not.toHaveBeenCalled();
  });
});
