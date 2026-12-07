import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  dispatchEmailActionJobs: vi.fn(),
  listEmailActionJobStates: vi.fn(),
  processEmailActionJobs: vi.fn(),
  afterCallbacks: [] as Array<() => unknown>
}));

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (callback: () => unknown) => {
      mocks.afterCallbacks.push(callback);
    }
  };
});

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) {
      throw new Error("Authentication required.");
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

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

vi.mock("@/lib/server/email-action-jobs", () => ({
  emailActionTypes: ["reply", "contacts", "work", "calendar", "research"],
  dispatchEmailActionJobs: mocks.dispatchEmailActionJobs,
  listEmailActionJobStates: mocks.listEmailActionJobStates,
  processEmailActionJobs: mocks.processEmailActionJobs
}));

import { GET, POST } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.afterCallbacks.length = 0;
  mocks.dispatchEmailActionJobs.mockReset().mockResolvedValue({
    jobs: [{ id: "job-1", messageId: "msg-1", actionType: "reply", status: "queued" }]
  });
  mocks.listEmailActionJobStates.mockReset().mockResolvedValue([
    { id: "job-1", messageId: "msg-1", actionType: "reply", status: "queued" }
  ]);
  mocks.processEmailActionJobs.mockReset().mockResolvedValue({ processed: 1, results: [] });
});

describe("POST /api/email/action-jobs", () => {
  it("dispatches jobs and schedules a processing kick", async () => {
    const response = await POST(new Request("http://localhost/api/email/action-jobs", {
      method: "POST",
      body: JSON.stringify({ message_ids: ["msg-1"], actions: ["reply"], instructions: "Keep it short." })
    }) as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jobs: [{ id: "job-1", messageId: "msg-1", actionType: "reply", status: "queued" }]
    });
    expect(mocks.dispatchEmailActionJobs).toHaveBeenCalledWith("u1", {
      messageIds: ["msg-1"],
      actions: ["reply"],
      instructions: "Keep it short."
    });
    expect(mocks.afterCallbacks).toHaveLength(1);
    await mocks.afterCallbacks[0]();
    expect(mocks.processEmailActionJobs).toHaveBeenCalledWith(10);
  });

  it.each([
    { body: { actions: ["reply"] }, label: "missing message_ids" },
    { body: { message_ids: [] }, label: "empty message_ids" },
    { body: { message_ids: ["msg-1"] }, label: "missing actions" },
    { body: { message_ids: ["msg-1"], actions: [] }, label: "empty actions" },
    { body: { message_ids: ["msg-1"], actions: ["bogus"] }, label: "unsupported action" },
    { body: { message_ids: Array.from({ length: 101 }, (_, index) => `msg-${index}`), actions: ["reply"] }, label: "more than 100 ids" }
  ])("returns 400 for $label", async ({ body }) => {
    const response = await POST(new Request("http://localhost/api/email/action-jobs", {
      method: "POST",
      body: JSON.stringify(body)
    }) as never);

    expect(response.status).toBe(400);
    expect(mocks.dispatchEmailActionJobs).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await POST(new Request("http://localhost/api/email/action-jobs", {
      method: "POST",
      body: JSON.stringify({ message_ids: ["msg-1"], actions: ["reply"] })
    }) as never);

    expect(response.status).toBe(401);
    expect(mocks.dispatchEmailActionJobs).not.toHaveBeenCalled();
  });
});

describe("GET /api/email/action-jobs", () => {
  it("returns latest jobs for the requested message ids", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/action-jobs?message_ids=msg-1,msg-2") as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jobs: [{ id: "job-1", messageId: "msg-1", actionType: "reply", status: "queued" }]
    });
    expect(mocks.listEmailActionJobStates).toHaveBeenCalledWith("u1", ["msg-1", "msg-2"]);
  });

  it("returns active jobs when no message ids are given", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/action-jobs") as never);

    expect(response.status).toBe(200);
    expect(mocks.listEmailActionJobStates).toHaveBeenCalledWith("u1", undefined);
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost/api/email/action-jobs") as never);

    expect(response.status).toBe(401);
    expect(mocks.listEmailActionJobStates).not.toHaveBeenCalled();
  });
});
