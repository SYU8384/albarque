import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  applyEmailMessageCommand: vi.fn()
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

vi.mock("@/lib/server/email-commands", () => ({
  applyEmailMessageCommand: mocks.applyEmailMessageCommand
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: error instanceof Error && error.name === "EmailServiceConflictError" ? 409 : 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.applyEmailMessageCommand.mockReset().mockResolvedValue({ id: "msg-1", workflowState: "done" });
});

describe("POST /api/email/messages/[id]/commands", () => {
  it("dispatches intent commands with optimistic concurrency", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command: "archive", expectedUpdatedAt: "2026-06-20T00:00:00.000Z" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ message: { id: "msg-1", workflowState: "done" } });
    expect(mocks.applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", {
      command: "archive",
      expectedUpdatedAt: "2026-06-20T00:00:00.000Z"
    });
  });

  it("passes expectedUpdatedAt through to applyEmailTriageUpdate", async () => {
    const { applyEmailMessageCommand } = await import("@/lib/server/email-commands");
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command: "archive", expectedUpdatedAt: "2026-06-20T00:00:00.000Z" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(200);
    expect(applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", {
      command: "archive",
      expectedUpdatedAt: "2026-06-20T00:00:00.000Z"
    });
  });

  it("accepts explicit user triage override commands", async () => {
    for (const command of ["mark_fyi", "mark_suggestions"] as const) {
      mocks.applyEmailMessageCommand.mockClear();
      const response = await POST(
        new Request("http://localhost/api/email/messages/msg-1/commands", {
          method: "POST",
          body: JSON.stringify({ command })
        }) as never,
        { params: Promise.resolve({ id: "msg-1" }) }
      );

      expect(response.status).toBe(200);
      expect(mocks.applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", {
        command,
        expectedUpdatedAt: undefined
      });
    }
  });

  it("rejects retired commands before mutating", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command: "retired_command" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(400);
    expect(mocks.applyEmailMessageCommand).not.toHaveBeenCalled();
  });

  it.each(["flag", "unflag", "pin", "unpin"] as const)("accepts the %s marker command", async (command) => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(200);
    expect(mocks.applyEmailMessageCommand).toHaveBeenCalledWith("u1", "msg-1", {
      command,
      expectedUpdatedAt: undefined
    });
  });

  it("rejects unsupported commands before mutating", async () => {
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command: "priority_low" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Unsupported email command." });
    expect(mocks.applyEmailMessageCommand).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await POST(
      new Request("http://localhost/api/email/messages/msg-1/commands", {
        method: "POST",
        body: JSON.stringify({ command: "archive" })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );

    expect(response.status).toBe(401);
    expect(mocks.applyEmailMessageCommand).not.toHaveBeenCalled();
  });

  it("passes a valid snooze time and rejects a missing, past or distant one", async () => {
    mocks.applyEmailMessageCommand.mockResolvedValue({ id: "msg-1" });
    const call = (body: object) => POST(new Request("http://localhost/api/email/messages/msg-1/commands", { method: "POST", body: JSON.stringify(body) }) as never,
      { params: Promise.resolve({ id: "msg-1" }) });
    const until = new Date(Date.now() + 86_400_000).toISOString();
    expect((await call({ command: "snooze", until })).status).toBe(200);
    expect(mocks.applyEmailMessageCommand).toHaveBeenLastCalledWith("u1", "msg-1", expect.objectContaining({ command: "snooze", until }));
    mocks.applyEmailMessageCommand.mockClear();
    for (const bad of [undefined, "", new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() + 400 * 86_400_000).toISOString()]) {
      expect((await call({ command: "snooze", until: bad })).status).toBe(400);
    }
    expect(mocks.applyEmailMessageCommand).not.toHaveBeenCalled();
    expect((await call({ command: "unsnooze", until: "ignored" })).status).toBe(200);
    expect(mocks.applyEmailMessageCommand).toHaveBeenLastCalledWith("u1", "msg-1", expect.not.objectContaining({ until: expect.anything() }));
  });
});
