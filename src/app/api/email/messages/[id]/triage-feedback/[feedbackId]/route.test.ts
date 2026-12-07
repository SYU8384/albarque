import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "./route";

const mocks = vi.hoisted(() => ({ approve: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));
vi.mock("@/lib/server/email-triage-feedback", () => ({
  approveEmailTriageFeedback: mocks.approve,
  dismissEmailTriageFeedback: mocks.dismiss,
  emailTriageFeedbackErrorStatus: vi.fn(() => undefined)
}));
const context = { params: Promise.resolve({ id: "message-1", feedbackId: "feedback-1" }) };
function request(action: string) {
  return new NextRequest("http://localhost/api/email/messages/message-1/triage-feedback/feedback-1", {
    method: "PATCH", body: JSON.stringify({ action })
  });
}
describe("/api/email/messages/[id]/triage-feedback/[feedbackId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.approve.mockResolvedValue({ id: "feedback-1", status: "approved" });
    mocks.dismiss.mockResolvedValue({ id: "feedback-1", status: "dismissed" });
  });
  it("only approves a personal proposal when the owner requests it", async () => {
    const response = await PATCH(request("approve"), context);
    expect(response.status).toBe(200);
    expect(mocks.approve).toHaveBeenCalledWith("user-1", "feedback-1");
  });
  it("allows dismissal and rejects unsupported actions", async () => {
    const response = await PATCH(request("dismiss"), context);
    expect(response.status).toBe(200);
    expect(mocks.dismiss).toHaveBeenCalledWith("user-1", "feedback-1");
    expect((await PATCH(request("activate"), context)).status).toBe(400);
  });
});
