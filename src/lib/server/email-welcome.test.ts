import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fromMock = vi.hoisted(() => vi.fn());
const sendMock = vi.hoisted(() => vi.fn());

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: fromMock })
}));

vi.mock("./resend-inbound", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./resend-inbound")>();
  return {
    ...actual,
    createResendClient: () => ({ emails: { send: sendMock } })
  };
});

const gmailConnectorRow = {
  id: "connector-gmail",
  user_id: "user-1",
  provider: "gmail",
  from_email: "creator@gmail.com",
  smtp_host: "smtp.gmail.com",
  smtp_port: 465,
  smtp_secure: true,
  encrypted_smtp_username: "encrypted-creator@gmail.com",
  encrypted_smtp_password: "encrypted-apppassword123",
  status: "configured",
  last_error: null,
  updated_at: "2026-06-04T00:00:00Z"
};

type Row = Record<string, unknown>;

function makeChain(terminal: { single?: Row | null; maybeSingle?: Row | null; array?: Row[] }) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit", "in", "not", "match", "ilike", "upsert", "insert", "update", "delete"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.single = vi.fn(() => ({ data: terminal.single ?? null, error: null }));
  chain.maybeSingle = vi.fn(() => ({ data: terminal.maybeSingle ?? null, error: null }));
  chain.then = (onFulfilled: (v: unknown) => unknown) => {
    return Promise.resolve({ data: terminal.array ?? [], error: null }).then(onFulfilled);
  };
  return chain;
}

type TableState = {
  existingMessage?: Row;
  existingDraft?: Row;
  insertCapture?: { table: string; row: Row };
};

function setupMocks(state: TableState) {
  fromMock.mockImplementation((table: string) => {
    if (table === "email_connectors") {
      return makeChain({ maybeSingle: gmailConnectorRow, array: [gmailConnectorRow] });
    }
    if (table === "email_messages") {
      if (state.existingMessage) {
        return makeChain({ maybeSingle: state.existingMessage, array: [state.existingMessage] });
      }
      if (state.insertCapture?.table === "email_messages") {
        return makeChain({ single: state.insertCapture.row, array: [state.insertCapture.row] });
      }
      return makeChain({ maybeSingle: null, array: [] });
    }
    if (table === "email_drafts") {
      if (state.existingDraft) {
        return makeChain({ maybeSingle: state.existingDraft, array: [state.existingDraft] });
      }
      if (state.insertCapture?.table === "email_drafts") {
        return makeChain({ single: state.insertCapture.row, array: [state.insertCapture.row] });
      }
      return makeChain({ maybeSingle: null, array: [] });
    }
    return makeChain({ maybeSingle: null, array: [] });
  });
}

describe("createWelcomeDraft", () => {
  beforeEach(() => {
    fromMock.mockReset();
    sendMock.mockReset();
    delete process.env.ALBARQUE_EMAIL_DOMAIN;
    delete process.env.ALBARQUE_WELCOME_EMAIL_MODE;
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("creates a welcome message and draft on first call", async () => {
    const inserts: Array<{ table: string; row: Row }> = [];
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") {
        return makeChain({ maybeSingle: gmailConnectorRow, array: [gmailConnectorRow] });
      }
      if (table === "email_messages") {
        if (inserts.find((i) => i.table === "email_messages")) {
          const captured = inserts.find((i) => i.table === "email_messages")!;
          return makeChain({ single: captured.row, array: [captured.row] });
        }
        return makeChain({ maybeSingle: null, array: [] });
      }
      if (table === "email_drafts") {
        if (inserts.find((i) => i.table === "email_drafts")) {
          const captured = inserts.find((i) => i.table === "email_drafts")!;
          return makeChain({ single: captured.row, array: [captured.row] });
        }
        return makeChain({ maybeSingle: null, array: [] });
      }
      return makeChain({ maybeSingle: null, array: [] });
    });

    const originalInsert = fromMock;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") {
        const chain = makeChain({ maybeSingle: null, array: [] });
        const insertSpy = vi.fn((row: Row) => {
          const newRow = { id: "message-welcome-1", ...row };
          inserts.push({ table: "email_messages", row: newRow });
          return makeChain({ single: newRow, array: [newRow] });
        });
        (chain as Record<string, unknown>).insert = insertSpy;
        return chain;
      }
      if (table === "email_drafts") {
        const chain = makeChain({ maybeSingle: null, array: [] });
        const insertSpy = vi.fn((row: Row) => {
          const newRow = { id: "draft-welcome-1", ...row };
          inserts.push({ table: "email_drafts", row: newRow });
          return makeChain({ single: newRow, array: [newRow] });
        });
        (chain as Record<string, unknown>).insert = insertSpy;
        return chain;
      }
      if (table === "email_connectors") {
        return makeChain({ maybeSingle: gmailConnectorRow, array: [gmailConnectorRow] });
      }
      return makeChain({ maybeSingle: null, array: [] });
    });
    void originalInsert;

    const { createWelcomeDraft } = await import("./email-welcome");
    const draft = await createWelcomeDraft("user-1", { to: "creator@gmail.com", fromName: "Mina" });

    expect(draft.id).toBe("draft-welcome-1");
    expect(draft.toEmail).toBe("creator@gmail.com");
    expect(draft.fromEmail).toBe("creator@gmail.com");
    expect(draft.provider).toBe("gmail");
    expect(draft.subject).toBe("Your Albarque is ready");
    expect(draft.state).toBe("draft");
    expect(draft.suggestedReply).toContain("Albarque");
    expect(draft.actionItems).toEqual(expect.arrayContaining([expect.stringMatching(/welcome/i)]));

    const messageInsert = inserts.find((i) => i.table === "email_messages");
    expect(messageInsert).toBeDefined();
    expect((messageInsert!.row as Row).resend_email_id).toBe("welcome-user-1");
    expect((messageInsert!.row as Row).triage_source).toBe("system");
    expect((messageInsert!.row as Row).triage_queue).toBe("fyi");
    expect((messageInsert!.row as Row).triage_disposition).toBe("inbox");

    const draftInsert = inserts.find((i) => i.table === "email_drafts");
    expect(draftInsert).toBeDefined();
    expect((draftInsert!.row as Row).user_id).toBe("user-1");
    expect((draftInsert!.row as Row).state).toBe("draft");
  });

  it("is idempotent: returns the existing draft on a second call for the same user", async () => {
    const existingMessage = {
      id: "message-welcome-existing",
      user_id: "user-1",
      resend_email_id: "welcome-user-1",
      route_key: "rte_test",
      sender: "Albarque <om-rte_test@albarque.com>",
      recipients: ["creator@gmail.com"],
      subject: "Your Albarque is ready",
      text_body: "Welcome.",
      message_id: "welcome-msg-id",
      references_header: [],
      attachment_summaries: [],
      verification_matched: false,
      triage_queue: "fyi",
      triage_disposition: "inbox",
      triage_flags: [],
      triage_reason: "System welcome draft.",
      triage_version: 2,
      triage_user_locked_fields: [],
      triage_priority: "low",
      triage_source: "system",
      triage_summary: "Welcome to Albarque",
      triage_suggested_action: "Edit and send the welcome draft.",
      card_preview: "Welcome to Albarque",
      card_content_flags: [],
      received_at: "2026-06-15T00:00:00Z",
      processed_at: "2026-06-15T00:00:00Z"
    };
    const existingDraft = {
      id: "draft-welcome-existing",
      user_id: "user-1",
      message_id: "message-welcome-existing",
      provider: "gmail",
      to_email: "creator@gmail.com",
      from_email: "creator@gmail.com",
      subject: "Your Albarque is ready",
      summary: "Welcome to Albarque",
      suggested_reply: "Existing welcome body.",
      action_items: ["Edit and send the welcome draft."],
      state: "draft",
      last_error: null,
      updated_at: "2026-06-15T00:00:00Z",
      email_messages: existingMessage
    };

    let messageInsertCount = 0;
    let draftInsertCount = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") {
        return makeChain({ maybeSingle: gmailConnectorRow, array: [gmailConnectorRow] });
      }
      if (table === "email_messages") {
        if (messageInsertCount > 0) {
          return makeChain({ single: { id: "new-msg" }, array: [] });
        }
        const chain = makeChain({ maybeSingle: existingMessage, array: [existingMessage] });
        (chain as Record<string, unknown>).insert = vi.fn(() => {
          messageInsertCount += 1;
          return makeChain({ single: { id: "new-msg" }, array: [] });
        });
        return chain;
      }
      if (table === "email_drafts") {
        if (draftInsertCount > 0) {
          return makeChain({ single: { id: "new-draft" }, array: [] });
        }
        const chain = makeChain({ maybeSingle: existingDraft, array: [existingDraft] });
        (chain as Record<string, unknown>).insert = vi.fn(() => {
          draftInsertCount += 1;
          return makeChain({ single: { id: "new-draft" }, array: [] });
        });
        return chain;
      }
      return makeChain({ maybeSingle: null, array: [] });
    });

    const { createWelcomeDraft } = await import("./email-welcome");
    const draft = await createWelcomeDraft("user-1", { to: "creator@gmail.com" });

    expect(draft.id).toBe("draft-welcome-existing");
    expect(draft.suggestedReply).toBe("Existing welcome body.");
    expect(messageInsertCount).toBe(0);
    expect(draftInsertCount).toBe(0);
  });

  it("throws EmailServiceConfigError when no recipient is available", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") {
        return makeChain({ maybeSingle: null, array: [] });
      }
      return makeChain({ maybeSingle: null, array: [] });
    });

    const { createWelcomeDraft } = await import("./email-welcome");
      const { EmailServiceConfigError } = await import("./email-config");
    await expect(createWelcomeDraft("user-1", {})).rejects.toBeInstanceOf(EmailServiceConfigError);
  });

  it("keeps welcome delivery draft-only by default", async () => {
    const { sendWelcomeEmailIfEnabled } = await import("./email-welcome");

    await expect(sendWelcomeEmailIfEnabled("user-1", { id: "draft-1" })).resolves.toEqual({
      mode: "draft",
      status: "skipped"
    });
    expect(fromMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sends the welcome email through Resend when enabled", async () => {
    process.env.ALBARQUE_WELCOME_EMAIL_MODE = "send";
    const updates: Array<{ table: string; row: Row }> = [];
    const inserts: Array<{ table: string; row: Row }> = [];
    const draftRow = {
      id: "draft-welcome-1",
      user_id: "user-1",
      message_id: "message-welcome-1",
      provider: "gmail",
      to_email: "creator@gmail.com",
      from_email: "creator@gmail.com",
      subject: "Your Albarque is ready",
      summary: "Welcome to Albarque",
      suggested_reply: "Welcome body.",
      action_items: ["Edit and send the welcome draft."],
      state: "draft",
      last_error: null,
      updated_at: "2026-06-15T00:00:00Z",
      email_messages: { id: "message-welcome-1", user_id: "user-1" }
    };

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        const chain = makeChain({ maybeSingle: draftRow });
        (chain as Record<string, unknown>).update = vi.fn((row: Row) => {
          updates.push({ table, row });
          return makeChain({});
        });
        return chain;
      }
      if (table === "email_send_attempts") {
        const chain = makeChain({});
        (chain as Record<string, unknown>).insert = vi.fn((row: Row) => {
          const inserted = { id: "attempt-1", ...row };
          inserts.push({ table, row: inserted });
          return makeChain({ single: inserted });
        });
        (chain as Record<string, unknown>).update = vi.fn((row: Row) => {
          updates.push({ table, row });
          return makeChain({});
        });
        return chain;
      }
      return makeChain({});
    });
    sendMock.mockResolvedValue({ data: { id: "resend-welcome-1" }, error: null });

    const { sendWelcomeEmailIfEnabled } = await import("./email-welcome");
    await expect(sendWelcomeEmailIfEnabled("user-1", { id: "draft-welcome-1" })).resolves.toEqual({
      mode: "send",
      status: "sent",
      sentMessageId: "resend-welcome-1"
    });

    expect(inserts[0]).toMatchObject({
      table: "email_send_attempts",
      row: expect.objectContaining({ status: "sending", send_method: "resend" })
    });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      from: "Albarque <manager@albarque.com>",
      to: "creator@gmail.com",
      subject: "Your Albarque is ready",
      text: "Welcome body."
    }));
    expect(updates).toEqual(expect.arrayContaining([
      {
        table: "email_drafts",
        row: expect.objectContaining({
          state: "sent",
          sent_message_id: "resend-welcome-1",
          send_method: "resend"
        })
      },
      {
        table: "email_send_attempts",
        row: expect.objectContaining({
          status: "succeeded",
          provider_message_id: "resend-welcome-1"
        })
      }
    ]));
  });
});
