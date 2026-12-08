import { beforeEach, describe, expect, it, vi } from "vitest";
import { accountSendReceipt } from "@/lib/email-accounts";
import { EmailServiceConfigError } from "./email-config";
import { EmailServiceConflictError, EmailServiceDeliveryError, type EmailConnectorRow } from "./email-service-types";
import { GmailApiSendError } from "./gmail-outbound";
import { GmailOAuthReauthRequiredError } from "./gmail-oauth";
import { SmtpSubmissionRejected } from "./independent-smtp";
import { MailAccountError, MailAccountReadOnlyError, type StoredMailAccount } from "./mail-accounts";
import { MailSendNotSent } from "./mail-adapters";
import { OutboundSendFailure, type OutboundMessage, type OutboundSender, type OutboundSendHooks } from "./outbound-sender";
import { gmailConnectorSender, independentSmtpSender, legacySmtpSender, mailAccountSender, resendSender } from "./outbound-senders";

/**
 * Contract tests for each sending adapter against a fake transport. Every adapter must resolve with a
 * receipt or reject with an OutboundSendFailure that says whether anything may have been sent.
 */
type Row = Record<string, unknown>;
const fakes = vi.hoisted(() => ({
  claimLease: vi.fn(), releaseLease: vi.fn(), createAdapter: vi.fn(), adapterSend: vi.fn(), adapterClose: vi.fn(),
  authorizeSmtp: vi.fn(), submitSmtp: vi.fn(), gmailApi: vi.fn(), refreshToken: vi.fn(), smtpRelay: vi.fn(), resend: vi.fn(),
}));
vi.mock("./mail-accounts", async original => ({
  ...await original<typeof import("./mail-accounts")>(),
  claimMailAccount: fakes.claimLease,
  releaseMailAccount: fakes.releaseLease,
}));
vi.mock("./mail-adapters", async original => ({ ...await original<typeof import("./mail-adapters")>(), createMailAdapter: fakes.createAdapter }));
vi.mock("./independent-smtp", async original => ({
  ...await original<typeof import("./independent-smtp")>(),
  authorizedSmtpSender: fakes.authorizeSmtp,
  submitIndependentMail: fakes.submitSmtp,
}));
vi.mock("./gmail-outbound", async original => ({ ...await original<typeof import("./gmail-outbound")>(), sendGmailApiMessage: fakes.gmailApi }));
vi.mock("./gmail-oauth", async original => ({ ...await original<typeof import("./gmail-oauth")>(), refreshGmailAccessToken: fakes.refreshToken }));
vi.mock("./smtp-relay", async original => ({ ...await original<typeof import("./smtp-relay")>(), sendThreadedReply: fakes.smtpRelay }));
vi.mock("./resend-outbound", () => ({ sendResendThreadedReply: fakes.resend }));
vi.mock("./secret-crypto", () => ({ decryptSecret: (s: string) => s.replace(/^sealed:/, ""), encryptSecret: (s: string) => `sealed:${s}` }));

const mailbox = "40000000-0000-4000-8000-00000000000a";
const account = { id: mailbox, user_id: "alice", provider: "gmail", transport: "gmail_api", email: "owner@gmail.example" } as unknown as StoredMailAccount;
const message = (patch: Partial<OutboundMessage> = {}): OutboundMessage => ({
  kind: "reply", to: ["Customer <Customer@Example.net>", "second@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"],
  subject: "Re: Hours", text: "Thursday works.", html: "<p>Thursday works.</p>", highPriority: true,
  attachments: [{ filename: "a.txt", content: Buffer.from("a"), contentType: "text/plain" }],
  original: { messageId: "<question@example.net>", references: ["<root@example.net>"] }, ...patch,
});
const connector = (patch: Partial<EmailConnectorRow> = {}): EmailConnectorRow => ({
  user_id: "alice", provider: "gmail", from_email: "owner@gmail.example", smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_secure: true,
  encrypted_smtp_username: "sealed:owner@gmail.example", encrypted_smtp_password: "sealed:app-password", status: "configured",
  last_error: null, updated_at: "", ...patch,
});
const oauth = (patch: Partial<EmailConnectorRow> = {}) => connector({
  auth_method: "oauth", encrypted_smtp_username: null, encrypted_smtp_password: null, encrypted_oauth_refresh_token: "sealed:refresh",
  encrypted_oauth_access_token: "sealed:cached", oauth_access_token_expires_at: new Date(Date.now() + 600_000).toISOString(), ...patch,
});

const connectorWrites: Row[] = [];
const db = {
  from: () => {
    const query = { update: (patch: Row) => { connectorWrites.push(patch); return query; }, eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve) };
    return query;
  },
} as unknown as Parameters<typeof legacySmtpSender>[1];

function hooks(patch: Partial<OutboundSendHooks> = {}) {
  return { beforeContact: vi.fn(async () => { }), onPrepared: vi.fn(async () => { }), ...patch };
}
async function failureOf(sending: Promise<unknown>) {
  const error = await sending.then(() => undefined, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(OutboundSendFailure);
  return error as OutboundSendFailure;
}

type Adapter = { name: string; make: () => OutboundSender; transport: () => ReturnType<typeof vi.fn> };
const adapters: Adapter[] = [
  { name: "mail account", make: () => mailAccountSender({ userId: "alice", account, fromEmail: "alias@example.org" }), transport: () => fakes.adapterSend },
  { name: "independent SMTP", make: () => independentSmtpSender({ userId: "alice", identityId: "identity", accountId: mailbox, fromEmail: "support@brand.example", profileRevision: "rev" }), transport: () => fakes.submitSmtp },
  { name: "Gmail connector", make: () => gmailConnectorSender(oauth(), db), transport: () => fakes.gmailApi },
  { name: "legacy SMTP", make: () => legacySmtpSender(connector(), db), transport: () => fakes.smtpRelay },
  { name: "Resend", make: () => resendSender(connector()), transport: () => fakes.resend },
];

beforeEach(() => {
  vi.resetAllMocks();
  connectorWrites.length = 0;
  fakes.claimLease.mockResolvedValue({ account, leaseId: "lease" });
  fakes.releaseLease.mockResolvedValue(undefined);
  fakes.adapterClose.mockResolvedValue(undefined);
  fakes.adapterSend.mockResolvedValue({ id: "native-id", accepted: true });
  fakes.createAdapter.mockResolvedValue({ send: fakes.adapterSend, close: fakes.adapterClose });
  fakes.authorizeSmtp.mockResolvedValue({ identity: { display_name: "Brand Support", email: "support@brand.example", reply_to: null }, profile: {} });
  fakes.submitSmtp.mockResolvedValue({ id: "<relay-id@brand.example>", accepted: true });
  fakes.gmailApi.mockResolvedValue("gmail-id");
  fakes.smtpRelay.mockResolvedValue("<relay@gmail.example>");
  fakes.resend.mockResolvedValue("resend-id");
});

describe.each(adapters)("the $name sender contract", ({ make, transport }) => {
  it("sends once and resolves with a receipt", async () => {
    const receipt = await make().send(message(), hooks());
    expect(receipt.providerMessageId).toEqual(expect.any(String));
    expect(transport()).toHaveBeenCalledOnce();
  });

  it("runs beforeContact before the transport, and a failure there is definite and leaves the transport untouched", async () => {
    const order: string[] = [];
    transport().mockImplementation(async () => { order.push("transport"); throw new Error("not reached in the second send"); });
    const sender = make();
    await sender.send(message(), hooks({ beforeContact: async () => { order.push("beforeContact"); } })).catch(() => undefined);
    expect(order).toEqual(["beforeContact", "transport"]);

    transport().mockClear();
    const failure = await failureOf(sender.send(message(), hooks({ beforeContact: async () => { throw new Error("claim lost"); } })));
    expect(failure.delivery).toBe("not_sent");
    expect(failure.recordedError).toEqual(new Error("claim lost"));
    expect(transport()).not.toHaveBeenCalled();
  });
});

describe("mailbox account sender", () => {
  const sender = () => mailAccountSender({ userId: "alice", account, fromEmail: "alias@example.org" });

  it("puts the account's name beside the address in From", async () => {
    fakes.claimLease.mockResolvedValueOnce({ account: { ...account, display_name: "Alice Example" }, leaseId: "lease" });
    await sender().send(message(), hooks());
    expect(fakes.adapterSend).toHaveBeenCalledWith(expect.objectContaining({ fromName: "Alice Example" }), expect.any(Function));
  });

  it("sends from the chosen address with the original thread and returns an account-scoped receipt", async () => {
    const ical = { method: "REPLY" as const, content: "BEGIN:VCALENDAR" };
    const receipt = await sender().send(message({ kind: "forward", icalEvent: ical }), hooks());
    expect(fakes.createAdapter).toHaveBeenCalledWith(account, "alias@example.org");
    expect(fakes.adapterSend).toHaveBeenCalledWith({
      highPriority: true, to: ["customer@example.net", "second@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"],
      subject: "Re: Hours", text: "Thursday works.", html: "<p>Thursday works.</p>", attachments: message().attachments,
      inReplyTo: "<question@example.net>", references: ["<root@example.net>"], icalEvent: ical, fromName: null,
    }, expect.any(Function));
    expect(receipt).toEqual({ providerMessageId: accountSendReceipt(mailbox, "native-id") });
    expect(fakes.adapterClose).toHaveBeenCalledOnce();
    expect(fakes.releaseLease).toHaveBeenCalledWith(account, "lease");
  });

  it("returns the receipt even when releasing the mailbox lease fails afterwards", async () => {
    fakes.releaseLease.mockRejectedValue(new Error("lease row gone"));
    await expect(sender().send(message(), hooks())).resolves.toEqual({ providerMessageId: accountSendReceipt(mailbox, "native-id") });
  });

  it("is definite and shows the mailbox error when the lease cannot be taken", async () => {
    const busy = new MailAccountError("Account is busy, disconnected, or waiting to retry.", 409);
    fakes.claimLease.mockRejectedValue(busy);
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure).toMatchObject({ delivery: "not_sent", userError: busy, retryable: false });
    expect(fakes.createAdapter).not.toHaveBeenCalled();
    expect(fakes.releaseLease).not.toHaveBeenCalled();
  });

  it("is definite and releases the lease when the adapter cannot be created", async () => {
    fakes.createAdapter.mockRejectedValue(new MailAccountError("The alias is unavailable or not verified.", 409));
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure.delivery).toBe("not_sent");
    expect(fakes.releaseLease).toHaveBeenCalledWith(account, "lease");
  });

  it.each([
    [401, /Reconnect the account/],
    [400, /did not accept this message/],
  ])("turns a provider refusal (%s) into a retryable definite failure", async (status, shown) => {
    fakes.adapterSend.mockRejectedValue(new MailSendNotSent(status));
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure).toMatchObject({ delivery: "not_sent", retryable: true });
    expect(failure.userError).toBeInstanceOf(EmailServiceDeliveryError);
    expect(failure.userError.message).toMatch(shown);
  });

  it("turns a read-only mailbox into a definite conflict", async () => {
    fakes.adapterSend.mockRejectedValue(new MailAccountReadOnlyError());
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure.delivery).toBe("not_sent");
    expect(failure.userError).toBeInstanceOf(EmailServiceConflictError);
  });

  it("reports the prepared receipt, and keeps it on an ambiguous failure", async () => {
    const onPrepared = vi.fn(async () => { });
    fakes.adapterSend.mockImplementation(async (_mail: unknown, prepared: (id: string) => Promise<void>) => {
      await prepared("graph-draft");
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    const failure = await failureOf(sender().send(message(), hooks({ onPrepared })));
    const receipt = accountSendReceipt(mailbox, "graph-draft");
    expect(onPrepared).toHaveBeenCalledWith(receipt);
    expect(failure).toMatchObject({ delivery: "unknown", retryable: false, providerMessageId: receipt });
    expect(failure.userError.message).toMatch(/Check Sent before sending again/);
    expect(fakes.adapterClose).toHaveBeenCalledOnce();
  });
});

describe("independent SMTP sender", () => {
  const sender = (accountId: string | null = mailbox) =>
    independentSmtpSender({ userId: "alice", identityId: "identity", accountId, fromEmail: "support@brand.example", profileRevision: "rev" });

  it("submits with the original thread and keeps the submission with an account-scoped receipt", async () => {
    const receipt = await sender().send(message({ kind: "forward" }), hooks());
    expect(fakes.authorizeSmtp).toHaveBeenCalledWith("alice", "identity", mailbox, "support@brand.example", "rev");
    expect(fakes.submitSmtp).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      to: ["customer@example.net", "second@example.net"], inReplyTo: "<question@example.net>", references: ["<root@example.net>"],
    }));
    expect(receipt).toEqual({
      providerMessageId: accountSendReceipt(mailbox, "<relay-id@brand.example>"),
      submission: {
        messageId: "<relay-id@brand.example>", from: { name: "Brand Support", address: "support@brand.example" }, replyTo: null,
        to: ["customer@example.net", "second@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"],
        inReplyTo: "<question@example.net>", references: ["<root@example.net>"], text: "Thursday works.", html: "<p>Thursday works.</p>",
      },
    });
  });

  it("uses the server's own message id when the identity has no mailbox", async () => {
    await expect(sender(null).send(message(), hooks())).resolves.toMatchObject({ providerMessageId: "<relay-id@brand.example>" });
  });

  it("is definite when the identity is no longer authorised", async () => {
    const disabled = new MailAccountError("Independent SMTP is disabled.", 409);
    fakes.authorizeSmtp.mockRejectedValue(disabled);
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure).toMatchObject({ delivery: "not_sent", userError: disabled });
    expect(fakes.submitSmtp).not.toHaveBeenCalled();
  });

  it("is definite and not retryable when the server rejects the submission", async () => {
    fakes.submitSmtp.mockRejectedValue(new SmtpSubmissionRejected("SMTP authentication failed."));
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure).toMatchObject({ delivery: "not_sent", retryable: false });
    expect(failure.userError.message).toBe("SMTP authentication failed.");
  });

  it("is unknown when the server may have accepted the message", async () => {
    fakes.submitSmtp.mockRejectedValue(new Error("Connection closed after DATA"));
    const failure = await failureOf(sender().send(message(), hooks()));
    expect(failure).toMatchObject({ delivery: "unknown", providerMessageId: "" });
    expect(failure.recordedError).toEqual(new Error("SMTP submission could not be confirmed."));
  });
});

describe("legacy connector senders", () => {
  it("collapses one recipient to a string and leaves a forward unthreaded", async () => {
    await resendSender(connector()).send(message({ kind: "forward", to: ["Customer <Customer@Example.net>"] }), hooks());
    expect(fakes.resend).toHaveBeenCalledWith(expect.objectContaining({
      fromEmail: "owner@gmail.example", to: "customer@example.net", inReplyTo: "", references: [],
    }));
  });

  it("threads a reply with the parent appended to References", async () => {
    await legacySmtpSender(connector(), db).send(message(), hooks());
    expect(fakes.smtpRelay).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ smtpUsername: "owner@gmail.example", smtpPassword: "app-password" }),
      to: ["customer@example.net", "second@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"],
      inReplyTo: "<question@example.net>", references: ["<root@example.net>", "<question@example.net>"],
    }));
  });

  it("sends Gmail OAuth mail with the cached token and records smtp only when a refresh token is stored", async () => {
    expect(gmailConnectorSender(oauth(), db).sendMethod).toBe("smtp");
    expect(gmailConnectorSender(oauth({ encrypted_oauth_refresh_token: null }), db).sendMethod).toBe("resend");
    await gmailConnectorSender(oauth(), db).send(message({ kind: "new" }), hooks());
    expect(fakes.gmailApi).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "cached", from: "owner@gmail.example", inReplyTo: undefined, references: [] }));
    expect(fakes.refreshToken).not.toHaveBeenCalled();
  });

  it("refreshes an expiring Gmail token and stores the new one", async () => {
    fakes.refreshToken.mockResolvedValue({ accessToken: "fresh", expiresInSeconds: 3600 });
    await gmailConnectorSender(oauth({ oauth_access_token_expires_at: new Date(Date.now() + 1000).toISOString() }), db).send(message(), hooks());
    expect(fakes.refreshToken).toHaveBeenCalledWith("refresh");
    expect(fakes.gmailApi).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "fresh" }));
    expect(connectorWrites[0]).toMatchObject({ encrypted_oauth_access_token: "sealed:fresh" });
  });

  it("uses the connector's OAuth token for SMTP when the connector is not Gmail", async () => {
    await legacySmtpSender(oauth({ provider: "outlook", oauth_granted_email: "granted@outlook.example" }), db).send(message(), hooks());
    expect(fakes.smtpRelay).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ smtpUsername: "granted@outlook.example", smtpPassword: "", oauthAccessToken: "cached" }),
    }));
  });

  it.each<[string, () => OutboundSender, () => ReturnType<typeof vi.fn>, unknown, RegExp, unknown]>([
    ["a revoked Gmail grant", () => gmailConnectorSender(oauth({ encrypted_oauth_access_token: null, encrypted_oauth_refresh_token: null }), db), () => fakes.gmailApi,
      undefined, /Gmail access was revoked/, EmailServiceConfigError],
    ["a Gmail OAuth login rejection", () => gmailConnectorSender(oauth(), db), () => fakes.gmailApi, new Error("Invalid login"),
      /Gmail rejected the Google authorization/, EmailServiceConfigError],
    ["a Gmail API permission refusal", () => gmailConnectorSender(oauth(), db), () => fakes.gmailApi, new GmailApiSendError(403),
      /Gmail needs permission to send email/, EmailServiceConfigError],
    ["an app password rejection", () => legacySmtpSender(connector({ provider: "outlook" }), db), () => fakes.smtpRelay, new Error("535 authentication failed"),
      /Outlook rejected the saved sign-in/, EmailServiceConfigError],
    ["an unverified Resend domain", () => resendSender(connector()), () => fakes.resend, new Error("The sender domain is not verified"),
      /delivery domain is not verified/, EmailServiceConfigError],
    ["a network timeout", () => legacySmtpSender(connector(), db), () => fakes.smtpRelay, new Error("Connection timed out"),
      /temporarily unavailable/, EmailServiceDeliveryError],
    ["any other error", () => resendSender(connector()), () => fakes.resend, new Error("Resend failed"),
      /Email could not be sent/, EmailServiceDeliveryError],
  ])("treats %s as nothing sent and explains it", async (_name, make, transport, thrown, shown, type) => {
    if (thrown) transport().mockRejectedValue(thrown);
    const failure = await failureOf(make().send(message(), hooks()));
    expect(failure.delivery).toBe("not_sent");
    expect(failure.userError).toBeInstanceOf(type);
    expect(failure.userError.message).toMatch(shown);
    if (thrown) expect(failure.recordedError).toBe(thrown);
    else expect(failure.recordedError).toBeInstanceOf(GmailOAuthReauthRequiredError);
  });

  it("marks a revoked refresh token for reconnection", async () => {
    fakes.refreshToken.mockRejectedValue(new GmailOAuthReauthRequiredError());
    await failureOf(gmailConnectorSender(oauth({ encrypted_oauth_access_token: null }), db).send(message(), hooks()));
    expect(connectorWrites[0]).toMatchObject({ status: "verification_failed" });
  });
});
