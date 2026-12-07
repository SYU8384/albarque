import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ applyEmailMessageCommand: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "u1", email: "u@x" }),
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/email-commands", () => ({ applyEmailMessageCommand: mocks.applyEmailMessageCommand }));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: error instanceof Error && error.name === "EmailServiceConflictError" ? 409 : 500,
    body: { error: error instanceof Error ? error.message : String(error) },
  }),
}));

import { POST } from "./route";

const call = (body: object) => POST(new Request("http://localhost/api/email/messages/msg-1/commands", { method: "POST", body: JSON.stringify(body) }) as never,
  { params: Promise.resolve({ id: "msg-1" }) });

beforeEach(() => {
  mocks.applyEmailMessageCommand.mockReset().mockResolvedValue({ id: "msg-1", mutedAt: "2026-12-06T09:00:00.000Z" });
});

it.each(["mute", "unmute"])("accepts the %s command for the whole conversation", async (command) => {
  const response = await call({ command, conversation: true, until: "ignored" });
  expect(response.status).toBe(200);
  expect(mocks.applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", expect.objectContaining({ command, conversation: true }));
  expect(mocks.applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", expect.not.objectContaining({ until: expect.anything() }));
});

it("reports a refused mute as a conflict", async () => {
  const error = new Error("Only Inbox and archived conversations can be muted.");
  error.name = "EmailServiceConflictError";
  mocks.applyEmailMessageCommand.mockRejectedValue(error);
  const response = await call({ command: "mute", conversation: true });
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({ error: "Only Inbox and archived conversations can be muted." });
});
