import { describe, expect, it, vi } from "vitest";
import { PATCH } from "./route";

vi.mock("@/lib/server/email-api-error", async () => ({
  emailApiErrorResponse: (error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    return { status: 500, body: { error: message } };
  }
}));
vi.mock("@/lib/server/email-commands", async () => ({
  updateEmailMessageTriage: vi.fn()
}));

import { updateEmailMessageTriage } from "@/lib/server/email-commands";

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/email/messages/msg-1/triage", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }) as unknown as import("next/server").NextRequest;
}

vi.mock("@/lib/server/supabase-server", () => ({
  authApiErrorResponse: () => null,
  requireAuthenticatedUser: () => Promise.resolve({ id: "user-1", email: "user@example.com" })
}));

describe("PATCH /api/email/messages/[id]/triage", () => {
  it("rejects invalid expectedUpdatedAt", async () => {
    const response = await PATCH(makeRequest({ expectedUpdatedAt: "not-a-date" }), { params: Promise.resolve({ id: "msg-1" }) });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("Invalid expectedUpdatedAt.");
  });

  it("accepts valid expectedUpdatedAt", async () => {
    vi.mocked(updateEmailMessageTriage).mockResolvedValueOnce({ id: "msg-1" } as never);
    const response = await PATCH(makeRequest({ expectedUpdatedAt: "2026-06-20T00:00:00.000Z" }), { params: Promise.resolve({ id: "msg-1" }) });
    expect(response.status).toBe(200);
  });

  it("rejects invalid acceptSuggestedLabelIds", async () => {
    const response = await PATCH(makeRequest({ acceptSuggestedLabelIds: [123] }), { params: Promise.resolve({ id: "msg-1" }) });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("acceptSuggestedLabelIds must be an array of label ids.");
  });

  it("rejects invalid dismissSuggestedLabelIds", async () => {
    const response = await PATCH(makeRequest({ dismissSuggestedLabelIds: [123] }), { params: Promise.resolve({ id: "msg-1" }) });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("dismissSuggestedLabelIds must be an array of label ids.");
  });

  it("rejects invalid clearDismissedLabelIds", async () => {
    const response = await PATCH(makeRequest({ clearDismissedLabelIds: [123] }), { params: Promise.resolve({ id: "msg-1" }) });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("clearDismissedLabelIds must be an array of label ids.");
  });
});
