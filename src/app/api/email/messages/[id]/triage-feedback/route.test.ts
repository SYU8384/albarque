import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  submit: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));
vi.mock("@/lib/server/email-triage-feedback", () => ({
  listEmailTriageFeedback: mocks.list,
  submitEmailTriageFeedback: mocks.submit,
  emailTriageFeedbackErrorStatus: vi.fn(() => undefined)
}));

const snapshot = { queue: "fyi", priority: "low", disposition: "inbox", flags: [] };
function request(body?: unknown) {
  return new NextRequest("http://localhost/api/email/messages/message-1/triage-feedback", {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
const context = { params: Promise.resolve({ id: "message-1" }) };

describe("/api/email/messages/[id]/triage-feedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue([{ id: "feedback-1" }]);
    mocks.submit.mockResolvedValue({ id: "feedback-1", status: "ready" });
  });

  it("keeps feedback scoped to the authenticated user and message", async () => {
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ feedback: [{ id: "feedback-1" }] });
    expect(mocks.list).toHaveBeenCalledWith("user-1", "message-1");
  });

  it("requires valid corrected triage and a reason before creating feedback", async () => {
    const invalid = await POST(request({ reason: "wrong", before: snapshot, after: snapshot }), context);
    expect(invalid.status).toBe(400);
    expect(mocks.submit).not.toHaveBeenCalled();

    const response = await POST(request({
      reason: "This is editorial newsletter content, not an action for me.",
      before: { ...snapshot, queue: "review", priority: "high", flags: ["risk"] },
      after: snapshot,
      clientRequestId: "feedback-request-1"
    }), context);
    expect(response.status).toBe(201);
    expect(mocks.submit).toHaveBeenCalledWith("user-1", "message-1", expect.objectContaining({
      reason: "This is editorial newsletter content, not an action for me.",
      before: expect.objectContaining({ queue: "review", priority: "high" }),
      after: snapshot,
      clientRequestId: "feedback-request-1"
    }));
  });
});
