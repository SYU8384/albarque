import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sendMock, fromMock, rpcMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  fromMock: vi.fn(),
  rpcMock: vi.fn()
}));

vi.mock("./resend-inbound", () => ({
  createResendClient: () => ({
    emails: {
      send: sendMock
    }
  }),
  createResendReceivingClient: () => ({
    emails: {
      receiving: {
        get: vi.fn()
      }
    }
  })
}));

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: fromMock,
    rpc: rpcMock
  })
}));

vi.mock("./secret-crypto", () => ({
  decryptSecret: (encrypted: string) => encrypted.replace("encrypted-", ""),
  encryptSecret: (plain: string) => `encrypted-${plain}`,
  maskSecret: (secret: string) => "***"
}));

const sendThreadedReplyMock = vi.fn();
vi.mock("./smtp-relay", () => ({
  normalizeSmtpInput: (input: unknown) => input,
  verifySmtpCredentials: vi.fn(),
  sendThreadedReply: sendThreadedReplyMock
}));

const gmailConnectorRow = {
  id: "connector-gmail",
  user_id: "user-1",
  kind: "gmail",
  label: "Gmail",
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

const baseRouteRow = {
  id: "route-1",
  user_id: "user-1",
  route_key: "rte_test_abcdef1234567890abcdef",
  forwarding_verified: false,
  verification_token: "route-verify-token-123",
  agent_email: "om-rte_test@albarque.com",
  created_at: "2026-06-04T00:00:00Z",
  updated_at: "2026-06-04T00:00:00Z"
};

const baseSettingsRow = {
  user_id: "user-1",
  onboarding_complete: true,
  bootstrap_step: null,
  bootstrap_answers: null,
  identity_note_id: null,
  soul_note_id: null,
  agents_note_id: null,
  locale_preference: null,
  chat_messages: [],
  forwarding_verification_token: "om-verify-testtoken123",
  forwarding_verified_at: null
};

const gmailForwardingMessageRow = {
  id: "message-gmail-forwarding",
  user_id: "user-1",
  route_key: baseRouteRow.route_key,
  sender: "Gmail Team <forwarding-noreply@google.com>",
  subject: "Gmail Forwarding Confirmation - Receive Mail from creator@gmail.com",
  text_body: [
    "Please click the link below to confirm the request:",
    "https://mail-settings.google.com/mail/vf-abc123",
    "",
    "Confirmation code: 123456789"
  ].join("\n"),
  html_body: null,
  received_at: "2026-06-09T03:30:00Z"
};

const chineseGmailForwardingMessageRow = {
  ...gmailForwardingMessageRow,
  id: "message-gmail-forwarding-zh",
  sender: "forwarding-noreply@google.com",
  subject: "(Gmail) 转发确认 - 从 creator@gmail.com 接收邮件",
  text_body: [
    "请点击以下链接以确认此请求：",
    "https://mail-settings.google.com/mail/vf-zh123。",
    "",
    "确认码：987654321"
  ].join("\n"),
  received_at: "2026-06-09T04:30:00Z"
};

type Row = Record<string, unknown>;

function makeChain(singleResult: Row | null, arrayResult: Row[]) {
  let terminalMode: "single" | "array" = "array";
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit", "in", "not", "match", "ilike", "upsert", "insert", "delete"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(() => {
    terminalMode = "single";
    return { data: singleResult, error: null };
  });
  chain.update = vi.fn(() => ({
    eq: vi.fn(() => Promise.resolve({ data: null, error: null }))
  }));
  chain.single = vi.fn(() => ({ data: singleResult, error: null }));
  chain.then = (onFulfilled: (v: unknown) => unknown) => {
    const result = terminalMode === "single"
      ? { data: singleResult, error: null }
      : { data: arrayResult, error: null };
    return Promise.resolve(result).then(onFulfilled);
  };
  return chain;
}

function setupDefaultMocks() {
  fromMock.mockImplementation((table: string) => {
    if (table === "email_connectors") {
      return makeChain(gmailConnectorRow, [gmailConnectorRow]);
    }
    if (table === "email_routes") {
      return makeChain(baseRouteRow, [baseRouteRow]);
    }
    if (table === "workspace_settings") {
      return makeChain(baseSettingsRow, [baseSettingsRow]);
    }
    return makeChain(null, []);
  });
}

describe("sendForwardingVerificationEmail", () => {
  beforeEach(() => {
    sendMock.mockReset();
    fromMock.mockReset();
    rpcMock.mockReset().mockImplementation(async (_name: string, args: { p_message_id?: string }) => ({ data: { id: args?.p_message_id }, error: null }));
    sendMock.mockResolvedValue({ data: { id: "msg_resend_1" } });
    setupDefaultMocks();
    delete process.env.ALBARQUE_RESEND_FROM_EMAIL;
    process.env.ALBARQUE_EMAIL_DOMAIN = "albarque.com";
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("sends a verification email from Albarque to the user's verified address", async () => {
    sendMock.mockResolvedValue({ data: { id: "msg_resend_1" } });
    const { sendForwardingVerificationEmail } = await import("./email-forwarding");
    await sendForwardingVerificationEmail("user-1");

    expect(sendMock).toHaveBeenCalledTimes(1);
    const sentArgs = sendMock.mock.calls[0]?.[0] as {
      from: string;
      to: string;
      replyTo: string;
      subject: string;
      text: string;
    };
    expect(sentArgs.to).toBe("creator@gmail.com");
    expect(sentArgs.from).toContain("Albarque");
    expect(sentArgs.replyTo).toBe("creator@gmail.com");
    expect(sentArgs.subject).toBe("Verify your Albarque email forwarding");
    expect(sentArgs.text.toLowerCase()).toContain("verify");
    expect(sentArgs.text).toContain("route-verify-token-123");
    expect(sentArgs.text).toContain("Automatic verification token: route-verify-token-123");
    expect(sentArgs.text).toContain("You do not need to copy or enter the token below anywhere.");
    expect(sentArgs.text).toContain("Albarque reads this token automatically from the forwarded copy.");
    expect(sentArgs.text).not.toContain("Verification code:");
    expect(sendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("can send the setup test even when no SMTP secret is stored", async () => {
    sendThreadedReplyMock.mockReset();
    fromMock.mockImplementation(() => makeChain({
      ...gmailConnectorRow,
      encrypted_smtp_username: "",
      encrypted_smtp_password: ""
    }, []));
    const { sendForwardingVerificationEmail } = await import("./email-forwarding");
    await sendForwardingVerificationEmail("user-1");

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendThreadedReplyMock).not.toHaveBeenCalled();
    const sentArgs = sendMock.mock.calls[0]?.[0] as {
      from: string;
      to: string;
    };
    expect(sentArgs.to).toBe("creator@gmail.com");
    expect(sentArgs.from).toContain("Albarque");
  });

  it("retries with the Resend fallback sender when the Albarque domain is not verified for sending", async () => {
    sendMock
      .mockResolvedValueOnce({
        error: { message: "The albarque.com domain is not verified." }
      })
      .mockResolvedValueOnce({ data: { id: "msg_resend_2" } });
    const { sendForwardingVerificationEmail } = await import("./email-forwarding");
    await sendForwardingVerificationEmail("user-1");

    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({
      from: "Albarque <manager@albarque.com>",
      to: "creator@gmail.com",
      replyTo: "creator@gmail.com"
    });
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({
      from: "Albarque <onboarding@resend.dev>",
      to: "creator@gmail.com",
      replyTo: "creator@gmail.com"
    });
  });

  it("throws if no configured connector exists", async () => {
    fromMock.mockImplementation(() => makeChain(null, []));
    const { sendForwardingVerificationEmail } = await import("./email-forwarding");
    await expect(sendForwardingVerificationEmail("user-1")).rejects.toThrow(/connector/);
  });
});

describe("confirmForwardingVerification", () => {
  beforeEach(() => {
    fromMock.mockReset();
    setupDefaultMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("matches a valid token and reports success", async () => {
    const { confirmForwardingVerification } = await import("./email-forwarding");
    const result = await confirmForwardingVerification("om-verify-testtoken123");
    expect(result.matched).toBe(true);
  });

  it("returns matched: false for an unknown token", async () => {
    fromMock.mockImplementation(() => makeChain(null, []));
    const { confirmForwardingVerification } = await import("./email-forwarding");
    const result = await confirmForwardingVerification("om-verify-bogus");
    expect(result.matched).toBe(false);
  });
});

describe("Gmail forwarding confirmation", () => {
  beforeEach(() => {
    fromMock.mockReset();
    setupDefaultMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("extracts Gmail forwarding confirmation codes and links", async () => {
    const { parseGmailForwardingConfirmation } = await import("./email-forwarding");
    expect(parseGmailForwardingConfirmation(gmailForwardingMessageRow)).toEqual({
      provider: "gmail",
      receivedAt: "2026-06-09T03:30:00Z",
      subject: "Gmail Forwarding Confirmation - Receive Mail from creator@gmail.com",
      code: "123456789",
      confirmationUrl: "https://mail-settings.google.com/mail/vf-abc123"
    });
  });

  it("extracts localized Chinese Gmail forwarding confirmation codes and links", async () => {
    const { parseGmailForwardingConfirmation } = await import("./email-forwarding");
    expect(parseGmailForwardingConfirmation(chineseGmailForwardingMessageRow)).toEqual({
      provider: "gmail",
      receivedAt: "2026-06-09T04:30:00Z",
      subject: "(Gmail) 转发确认 - 从 creator@gmail.com 接收邮件",
      code: "987654321",
      confirmationUrl: "https://mail-settings.google.com/mail/vf-zh123"
    });
  });

  it("ignores unrelated Gmail messages", async () => {
    const { parseGmailForwardingConfirmation } = await import("./email-forwarding");
    expect(parseGmailForwardingConfirmation({
      ...gmailForwardingMessageRow,
      subject: "Security alert",
      text_body: "New sign-in to your Google Account."
    })).toBeNull();
  });

  it("ignores localized Gmail messages that are not forwarding confirmations", async () => {
    const { parseGmailForwardingConfirmation } = await import("./email-forwarding");
    expect(parseGmailForwardingConfirmation({
      ...chineseGmailForwardingMessageRow,
      subject: "(Gmail) 安全提醒 - 从 creator@gmail.com 接收邮件",
      text_body: [
        "有人刚刚登录了您的 Google 帐号。",
        "验证码：987654321",
        "https://mail-settings.google.com/mail/vf-zh123"
      ].join("\n")
    })).toBeNull();
  });

  it("finds the latest Gmail forwarding confirmation for the user's route", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") {
        return makeChain(baseRouteRow, [baseRouteRow]);
      }
      if (table === "email_messages") {
        return makeChain(null, [gmailForwardingMessageRow]);
      }
      return makeChain(null, []);
    });

    const { getEmailForwardingConfirmation } = await import("./email-forwarding");
    await expect(getEmailForwardingConfirmation("user-1", "gmail")).resolves.toEqual({
      provider: "gmail",
      receivedAt: "2026-06-09T03:30:00Z",
      subject: "Gmail Forwarding Confirmation - Receive Mail from creator@gmail.com",
      code: "123456789",
      confirmationUrl: "https://mail-settings.google.com/mail/vf-abc123"
    });
  });

  it.each([false, true])("stores Gmail forwarding confirmations without creating Inbox drafts (multi-account: %s)", async (multiAccount) => {
    let emailMessagesCalls = 0;
    const draftInsert = vi.fn();
    const accountChain = makeChain({ id: "linked-gmail", enabled: true }, [{ id: "linked-gmail" }, { id: "other-mailbox" }]);
    const messageChain = makeChain(gmailForwardingMessageRow, [gmailForwardingMessageRow]);

    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") {
        return makeChain(baseRouteRow, [baseRouteRow]);
      }
      if (table === "email_accounts") return accountChain;
      if (table === "email_connectors") {
        return makeChain(gmailConnectorRow, [gmailConnectorRow]);
      }
      if (table === "email_messages") {
        emailMessagesCalls += 1;
        return emailMessagesCalls === 1
          ? makeChain(null, [])
          : messageChain;
      }
      if (table === "email_drafts") {
        return { insert: draftInsert };
      }
      return makeChain(null, []);
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", String(multiAccount));
    try {
      await expect(routeInboundEmail({
        resendEmailId: "resend-gmail-forwarding",
        routeKey: baseRouteRow.route_key,
        from: "forwarding-noreply@google.com",
        to: [baseRouteRow.agent_email],
        cc: [],
        bcc: [],
        subject: gmailForwardingMessageRow.subject,
        text: gmailForwardingMessageRow.text_body,
        messageId: "<gmail-forwarding@example.com>",
        references: [],
        receivedAt: gmailForwardingMessageRow.received_at,
        attachments: []
      }, multiAccount ? {
        legacyGmailConnector: { id: gmailConnectorRow.id, userId: baseRouteRow.user_id }
      } : {})).resolves.toEqual({ routed: true, duplicate: false, providerConfirmation: true });
    } finally {
      vi.unstubAllEnvs();
    }

    if (multiAccount) {
      expect(accountChain.eq).toHaveBeenCalledWith("user_id", baseRouteRow.user_id);
      expect(accountChain.eq).toHaveBeenCalledWith("provider", "gmail");
      expect(accountChain.eq).toHaveBeenCalledWith("legacy_connector_id", gmailConnectorRow.id);
      expect(messageChain.insert).toHaveBeenCalledWith(expect.objectContaining({ provider: "gmail", account_id: "linked-gmail" }));
    }

    expect(draftInsert).not.toHaveBeenCalled();
    // The setup placement goes through the one triage write, not a direct column update.
    expect(rpcMock).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_user_id: baseRouteRow.user_id,
      p_patch: expect.objectContaining({ queue: expect.any(String), copy: expect.objectContaining({ summary: expect.any(String) }) })
    }));
  });

  it("deduplicates a legacy Gmail replay without changing another mailbox's stored copy", async () => {
    const linkedAccount = makeChain({ id: "linked-gmail", enabled: true }, []);
    const storedCopy = makeChain({ id: "existing-message", account_id: "other-gmail" }, []);
    const insert = makeChain(null, []);
    insert.single = vi.fn(() => ({
      data: null,
      error: { code: "23505", message: 'duplicate key value violates unique constraint "email_messages_gmail_message_idx"' }
    }));
    let messageQueries = 0;

    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain(baseRouteRow, []);
      if (table === "email_accounts") return linkedAccount;
      if (table === "email_messages") return [makeChain(null, []), insert, storedCopy][messageQueries++];
      throw new Error("Unexpected table: " + table);
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    try {
      await expect(routeInboundEmail({
        resendEmailId: "gmail:shared-gmail-id",
        gmailMessageId: "shared-gmail-id",
        routeKey: baseRouteRow.route_key,
        from: "sender@example.com",
        to: [baseRouteRow.agent_email],
        cc: [],
        bcc: [],
        subject: "Gmail replay",
        text: "Already stored",
        messageId: "<replay@example.com>",
        references: [],
        receivedAt: gmailForwardingMessageRow.received_at,
        attachments: []
      }, {
        legacyGmailConnector: { id: gmailConnectorRow.id, userId: baseRouteRow.user_id }
      })).resolves.toEqual({ routed: true, duplicate: true });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(storedCopy.eq).toHaveBeenCalledWith("user_id", baseRouteRow.user_id);
    expect(storedCopy.eq).toHaveBeenCalledWith("gmail_message_id", "shared-gmail-id");
    expect(storedCopy.update).not.toHaveBeenCalled();
  });

  it("stores localized Chinese Gmail forwarding confirmations without creating Inbox drafts", async () => {
    let emailMessagesCalls = 0;
    const draftInsert = vi.fn();

    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") {
        return makeChain(baseRouteRow, [baseRouteRow]);
      }
      if (table === "email_connectors") {
        return makeChain(gmailConnectorRow, [gmailConnectorRow]);
      }
      if (table === "email_messages") {
        emailMessagesCalls += 1;
        return emailMessagesCalls === 1
          ? makeChain(null, [])
          : makeChain(chineseGmailForwardingMessageRow, [chineseGmailForwardingMessageRow]);
      }
      if (table === "email_drafts") {
        return { insert: draftInsert };
      }
      return makeChain(null, []);
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await expect(routeInboundEmail({
      resendEmailId: "resend-gmail-forwarding-zh",
      routeKey: baseRouteRow.route_key,
      from: "forwarding-noreply@google.com",
      to: [baseRouteRow.agent_email],
      cc: [],
      bcc: [],
      subject: chineseGmailForwardingMessageRow.subject,
      text: chineseGmailForwardingMessageRow.text_body,
      messageId: "<gmail-forwarding-zh@example.com>",
      references: [],
      receivedAt: chineseGmailForwardingMessageRow.received_at,
      attachments: []
    })).resolves.toEqual({ routed: true, duplicate: false, providerConfirmation: true });

    expect(draftInsert).not.toHaveBeenCalled();
  });

  it("marks the route verified when the forwarded Albarque test email arrives without creating an Inbox draft", async () => {
    const routeUpdate = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ data: null, error: null })) }));
    const draftInsert = vi.fn();
    let emailMessagesCalls = 0;
    const testMessageRow = {
      ...gmailForwardingMessageRow,
      id: "message-albarque-test",
      sender: "Albarque <manager@albarque.com>",
      subject: "Verify your Albarque email forwarding",
      text_body: "Verification code: route-verify-token-123"
    };

    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") {
        const chain = makeChain(baseRouteRow, [baseRouteRow]);
        chain.update = routeUpdate;
        return chain;
      }
      if (table === "email_connectors") {
        return makeChain(gmailConnectorRow, [gmailConnectorRow]);
      }
      if (table === "email_messages") {
        emailMessagesCalls += 1;
        return emailMessagesCalls === 1
          ? makeChain(null, [])
          : makeChain(testMessageRow, [testMessageRow]);
      }
      if (table === "email_drafts") {
        return { insert: draftInsert };
      }
      return makeChain(null, []);
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await expect(routeInboundEmail({
      resendEmailId: "resend-albarque-test",
      routeKey: baseRouteRow.route_key,
      from: "Albarque <manager@albarque.com>",
      to: [baseRouteRow.agent_email],
      cc: [],
      bcc: [],
      subject: "Verify your Albarque email forwarding",
      text: "Verification code: route-verify-token-123",
      messageId: "<albarque-test@example.com>",
      references: [],
      receivedAt: "2026-06-14T00:00:00Z",
      attachments: []
    })).resolves.toEqual({ routed: true, duplicate: false, verificationMatched: true });

    expect(routeUpdate).toHaveBeenCalledWith(expect.objectContaining({ forwarding_verified: true }));
    expect(draftInsert).not.toHaveBeenCalled();
  });
});
