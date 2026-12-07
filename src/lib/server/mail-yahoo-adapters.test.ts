import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  credentials: {},
  imap: {
    usable: false,
    on: vi.fn(),
    close: vi.fn(),
    connect: vi.fn(),
    logout: vi.fn(),
    list: vi.fn(),
    getMailboxLock: vi.fn(),
    search: vi.fn(),
    fetch: vi.fn(),
    mailbox: { uidValidity: 7, highestModseq: 2 },
  },
  smtp: { verify: vi.fn(), close: vi.fn(), sendMail: vi.fn() },
  createImap: vi.fn(),
  createSmtp: vi.fn(),
}));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  accountCredentials: () => mocks.credentials,
}));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    constructor(options: unknown) {
      mocks.createImap(options);
      return mocks.imap;
    }
  },
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: unknown) => {
      mocks.createSmtp(options);
      return mocks.smtp;
    },
  },
}));
vi.mock("./mail-network", () => ({
  resolveMailEndpoints: async (host: string, port: number) => [{host:"203.0.113.1",port,servername:host}],
  resolveMailEndpoint: async (host: string, port: number) => ({
    host: "203.0.113.1",
    port,
    servername: host,
  }),
}));
import { createMailAdapter, verifyImapSmtp } from "./mail-adapters";
import { MAIL_PRESETS } from "../email-accounts";
import type { StoredMailAccount } from "./mail-accounts";
describe("IMAP/SMTP account transport", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.imap.logout.mockResolvedValue(undefined);
    mocks.imap.usable=false;
    mocks.imap.connect.mockImplementation(async()=>{mocks.imap.usable=true;});
    mocks.imap.close.mockImplementation(()=>{mocks.imap.usable=false;});
    mocks.smtp.verify.mockResolvedValue(undefined);
    mocks.imap.list.mockResolvedValue([{ path: "INBOX", name: "Inbox" }]);
    mocks.imap.getMailboxLock.mockResolvedValue({ release: vi.fn() });
    mocks.imap.search.mockResolvedValue([5]);
    mocks.imap.fetch.mockImplementation(async function* () {
      yield {
        uid: 5,
        source: Buffer.from("From: source@example.com\r\n\r\nmessage"),
        flags: new Set(["\\Seen"]),
      };
    });
    mocks.smtp.sendMail.mockResolvedValue({ messageId: "mocked-id" });
  });
  it.each(["yahoo", "yahoo_japan", "126"] as const)(
    "imports %s and routes a mocked reply through its own identity",
    async (provider) => {
      const email =
        provider === "126" ? "owner@126.com" : provider === "yahoo" ? "owner@yahoo.com" : "owner@yahoo.co.jp";
      mocks.credentials = {
        ...MAIL_PRESETS[provider],
        username: email,
        password: "fixture-only",
      };
      const account = {
        id: "account",
        user_id: "owner",
        provider,
        transport: "imap_smtp",
        email,
        status: "connected",
      } as StoredMailAccount;
      const adapter = await createMailAdapter(account);
      const folders = await adapter.folders();
      expect(folders[0].role).toBe("inbox");
      const batch = await adapter.batch(folders[0], {}, "2026-10-01");
      expect(batch.items[0].id).toBe("SU5CT1g:7:5");
      expect(batch.items[0].raw?.toString()).toContain("message");
      expect(batch.cursor.uidValidity).toBe("7");
      await adapter.send({
        to: ["recipient@example.com"],
        cc: [],
        bcc: [],
        subject: "Re: source",
        text: "Mock only",
        inReplyTo: "<source-id>",
        references: ["<source-id>"],
        attachments: [],
      });
      expect(mocks.smtp.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: email,
          inReplyTo: "<source-id>",
          references: ["<source-id>"],
        }),
      );
      expect(mocks.createImap).toHaveBeenCalledWith(
        expect.objectContaining({
          secure: true,
          tls: {
            servername: MAIL_PRESETS[provider].imapHost,
            rejectUnauthorized: true,
          },
        }),
      );
      expect(mocks.createSmtp).toHaveBeenCalledWith(
        expect.objectContaining({
          secure: true,
          auth: { user: email, pass: "fixture-only" },
        }),
      );
      await adapter.close();
    },
  );
  it("verifies both protocols without sending and closes both clients", async () => {
    await verifyImapSmtp({
      ...MAIL_PRESETS.yahoo,
      username: "fixture@yahoo.com",
      password: "fixture-only",
    });
    expect(mocks.imap.connect).toHaveBeenCalledOnce();
    expect(mocks.smtp.verify).toHaveBeenCalledOnce();
    expect(mocks.smtp.sendMail).not.toHaveBeenCalled();
    expect(mocks.imap.logout).toHaveBeenCalled();
    expect(mocks.smtp.close).toHaveBeenCalled();
  });
  it.each([
    [535, "sending_auth", "permanent_rejection"],
    [454, "sending_temporary", "temporary_rejection"],
  ] as const)("preserves safe SMTP diagnostics for response %s", async (responseCode, code, outcome) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.smtp.verify.mockRejectedValue({
      code: "EAUTH",
      responseCode,
      command: "AUTH LOGIN",
      response: `${responseCode} private provider response owner@163.com fixture-secret`,
      message: "private provider error fixture-secret",
    });
    await expect(verifyImapSmtp({
      ...MAIL_PRESETS["163"], username: "owner@163.com", password: "fixture-secret",
    })).rejects.toMatchObject({ code });
    expect(warn).toHaveBeenCalledWith("[mail-verification]", {
      phase: "smtp", errorCode: "EAUTH", responseCode, command: "AUTH LOGIN", outcome,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fixture-secret|owner@163|private provider/);
    expect(mocks.smtp.close).toHaveBeenCalledOnce();
    expect(mocks.smtp.sendMail).not.toHaveBeenCalled();
  });
  it("does not log arbitrary provider error fields", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.smtp.verify.mockRejectedValue({
      code: "secret-in-code", responseCode: "secret-in-status", command: "AUTH LOGIN secret-in-command",
      response: "secret-in-response", message: "secret-in-message",
    });
    await expect(verifyImapSmtp({
      ...MAIL_PRESETS["163"], username: "owner@163.com", password: "fixture-secret",
    })).rejects.toMatchObject({ code: "connection" });
    expect(warn).toHaveBeenCalledWith("[mail-verification]", {
      phase: "smtp", errorCode: "unknown", outcome: "connection_error",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  });
  it.each([
    ["imap", "receiving_auth"],
    ["smtp", "sending_auth"],
  ] as const)("redacts %s authentication errors", async (phase, code) => {
    if (phase === "imap")
      mocks.imap.connect.mockRejectedValue({
        authenticationFailed: true,
        message: "private",
      });
    else
      mocks.smtp.verify.mockRejectedValue({
        code: "EAUTH",
        message: "private",
      });
    await expect(
      verifyImapSmtp({
        ...MAIL_PRESETS.yahoo,
        username: "fixture@yahoo.com",
        password: "fixture-only",
      }),
    ).rejects.toMatchObject({
      code,
      message: "Unable to verify mailbox access.",
    });
    expect(mocks.smtp.sendMail).not.toHaveBeenCalled();
  });
});
