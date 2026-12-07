import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const fromMock = vi.hoisted(() => vi.fn());
const legacyConnectorMock = vi.hoisted(() => vi.fn());
const savePendingEmailDraftFromManualMock = vi.hoisted(() => vi.fn());
const getManualReplySenderMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "AuthRequiredError") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/email-drafts", () => ({
  getManualReplySender: getManualReplySenderMock,
  savePendingEmailDraftFromManual: savePendingEmailDraftFromManualMock
}));
vi.mock("@/lib/server/email-connectors", () => ({
  getFirstConfiguredConnectorForUser: legacyConnectorMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

vi.mock("@/lib/server/draft-failure-telemetry", () => ({
  recordDraftFailureEvent: vi.fn().mockResolvedValue(undefined)
}));

class AuthRequiredError extends Error {
  constructor() {
    super("Authentication required.");
    this.name = "AuthRequiredError";
  }
}

function makeChain(terminal: { single?: unknown; maybeSingle?: unknown }) {
  const chain: Record<string, unknown> = {
    select: vi.fn(() => chain),
    insert: vi.fn(() => chain),
    update: vi.fn(() => chain)
  };
  for (const m of ["eq", "gte", "order", "limit", "match"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.single = vi.fn(() => ({ data: terminal.single ?? null, error: null }));
  chain.maybeSingle = vi.fn(() => ({ data: terminal.maybeSingle ?? null, error: null }));
  return chain;
}

describe("GET /api/email/messages/[id]/manual-draft", () => {
  it("returns the owner-scoped verified options without caching", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    const options = { fromEmail: "support@example.org", senders: ["private@gmail.com", "support@example.org"] };
    getManualReplySenderMock.mockResolvedValue(options);
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/email/messages/msg-1/manual-draft") as never, {
      params: Promise.resolve({ id: "msg-1" }),
    });
    expect(getManualReplySenderMock).toHaveBeenCalledWith("u1", "msg-1");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual(options);
  });
});

describe("POST /api/email/messages/[id]/manual-draft", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset();
    savePendingEmailDraftFromManualMock.mockReset();
    fromMock.mockReset();
    legacyConnectorMock.mockReset().mockResolvedValue({ from_email: "me@x.com", provider: "gmail" });
  });

  it("uses the owning message account without requesting an ambiguous legacy default", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    legacyConnectorMock.mockRejectedValue(new Error("Select an email account before continuing."));
    savePendingEmailDraftFromManualMock.mockResolvedValue({ id: "draft-account-reply", accountId: "receiving-account", suggestedReply: "Draft only." });
    const { POST } = await import("./route");
    const res = await POST(new Request("http://localhost/api/email/messages/msg-1/manual-draft", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ suggestedReply: "Draft only." }),
    }) as never, { params: Promise.resolve({ id: "msg-1" }) });
    expect(res.status).toBe(200);
    expect(legacyConnectorMock).not.toHaveBeenCalled();
    expect(savePendingEmailDraftFromManualMock).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", messageId: "msg-1" }));
    await expect(res.json()).resolves.toMatchObject({ draft: { accountId: "receiving-account" } });
  });
  it("returns 401 when unauthenticated", async () => {
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/manual-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestedReply: "Hi back." })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 when the suggestedReply is empty", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/manual-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestedReply: "  " })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Reply text is required." });
    expect(savePendingEmailDraftFromManualMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the suggestedReply exceeds the size limit", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/manual-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestedReply: "x".repeat(20_001) })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    expect(res.status).toBe(400);
  });

  it("returns 200 with the created draft on success", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "u1", email: "u@x" });
    savePendingEmailDraftFromManualMock.mockResolvedValue({
      id: "draft-new",
      provider: "gmail",
      fromEmail: "me@x.com",
      toEmail: "creator@x.com",
      subject: "Re: hello",
      summary: "Manual reply",
      suggestedReply: "Hi back.",
      actionItems: ["Review and send the manual reply."],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-15T00:00:00.000Z",
      updatedAt: "2026-06-15T00:00:00.000Z"
    });
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/email/messages/msg-1/manual-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          suggestedReply: "Hi back.",
          subject: "Re: hello",
          toEmails: ["recipient@x.com", "second@x.com"],
          ccEmails: ["cc@x.com"],
          bccEmails: ["bcc@x.com"],
          replyMode: "custom",
          composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" }
        })
      }) as never,
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      draft: expect.objectContaining({ id: "draft-new", suggestedReply: "Hi back." })
    });
    expect(savePendingEmailDraftFromManualMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        messageId: "msg-1",
        suggestedReply: "Hi back.",
        subject: "Re: hello",
        toEmails: ["recipient@x.com", "second@x.com"],
        ccEmails: ["cc@x.com"],
        bccEmails: ["bcc@x.com"],
        replyMode: "custom",
        composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" }
      })
    );
  });
});
