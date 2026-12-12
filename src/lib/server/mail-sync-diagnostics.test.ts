import { describe, expect, it } from "vitest";
import { MailAccountError, oauthRefreshError } from "./mail-accounts";
import { mailProviderFailureCode, mailSyncFailureMetadata, mailSyncFailureReason, mailDatabaseFailureMetadata } from "./mail-sync-diagnostics";

describe("content-free mail sync diagnostics", () => {
  it.each([
    [403, "insufficientPermissions", "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS"],
    [429, "userRateLimitExceeded", "MAIL_PROVIDER_HTTP_429_USER_RATE_LIMIT"],
    [403, "private-token-or-mail-content", "MAIL_PROVIDER_HTTP_403"],
    [403, "toString", "MAIL_PROVIDER_HTTP_403"],
  ])("retains only allowlisted provider reasons (%s, %s)", async (status, reason, expected) => {
    const response = Response.json({ error: { message: "private provider prose", errors: [{ reason }] } }, { status: Number(status) });
    expect(await mailProviderFailureCode(response)).toBe(expected);
    expect(await response.json()).toHaveProperty("error.message", "private provider prose");
  });
  it("handles gateway HTML without reporting its content", async () => {
    expect(await mailProviderFailureCode(new Response("private gateway content", { status: 502 }))).toBe("MAIL_PROVIDER_HTTP_502");
  });
  it("distinguishes provider failures and size limits", () => {
    expect(mailSyncFailureMetadata("batch_read", new MailAccountError("private provider prose", 503, 120000, "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS"))).toEqual({ phase: "batch_read", kind: "provider", status: 503, code: "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS" });
    expect(mailSyncFailureMetadata("batch_read", new MailAccountError("private", 413))).toEqual({ phase: "batch_read", kind: "size_limit", status: 413 });
  });
  it("never serializes arbitrary messages, causes, or codes", () => {
    const error = new MailAccountError("private mailbox data", 503, 120000, "MAIL_PROVIDER_HTTP_403_PRIVATE_SECRET");
    error.cause = { token: "private token" };
    expect(mailSyncFailureMetadata("message_import", error)).toEqual({ phase: "message_import", kind: "message_import", status: 503 });
    expect(mailSyncFailureMetadata("message_import", { message: "private", token: "private" })).toEqual({ phase: "message_import", kind: "message_import" });
  });
  it("separates lease, missing MIME, timeout and internal failures", () => {
    expect(mailSyncFailureMetadata("message_import", new Error("Mailbox lease expired.")).kind).toBe("lease_or_commit");
    expect(mailSyncFailureMetadata("message_import", new Error("Message MIME missing.")).kind).toBe("mime_missing");
    expect(mailSyncFailureMetadata("batch_read", new DOMException("private", "TimeoutError")).kind).toBe("timeout");
    expect(mailSyncFailureMetadata("folders", new Error("private")).kind).toBe("internal");
  });
  it("logs a failed fetch as a network failure with its cause's code", () => {
    const cause = (code: string) => Object.assign(new Error("private"), { code });
    expect(mailSyncFailureMetadata("authorization", new TypeError("fetch failed", { cause: cause("ENOTFOUND") })))
      .toEqual({ phase: "authorization", kind: "transport", code: "ENOTFOUND", errorClass: "TypeError" });
    expect(mailSyncFailureMetadata("folders", new TypeError("fetch failed", { cause: cause("UND_ERR_CONNECT_TIMEOUT") })))
      .toEqual({ phase: "folders", kind: "timeout", code: "UND_ERR_CONNECT_TIMEOUT", errorClass: "TypeError" });
    expect(mailSyncFailureMetadata("folders", new TypeError("fetch failed", { cause: cause("PRIVATE_CODE") })))
      .toEqual({ phase: "folders", kind: "transport", errorClass: "TypeError" });
    // Any other TypeError is still a bug of ours.
    expect(mailSyncFailureMetadata("folders", new TypeError("private")).kind).toBe("internal");
  });
});

it("classifies known storage failures without disclosing their row details", () => {
  const error = new Error('duplicate key value violates unique constraint "email_messages_gmail_message_idx"; private row contents');
  expect(mailSyncFailureMetadata("mail_routing", error)).toEqual({ phase: "mail_routing", kind: "internal", code: "GMAIL_MESSAGE_UNIQUENESS" });
  expect(mailSyncFailureMetadata("mime_parse", new TypeError("private MIME text"))).toEqual({ phase: "mime_parse", kind: "internal", errorClass: "TypeError" });
});

it("reports database codes and owned constraints while discarding row values", () => {
  expect(mailDatabaseFailureMetadata({ code: "23514", message: 'new row violates check constraint "email_messages_triage_flags_check"', details: "private message and token" } as { code: string; message: string })).toEqual({ databaseCode: "23514", constraint: "email_messages_triage_flags_check" });
  expect(mailDatabaseFailureMetadata({ code: "private-token", message: 'constraint "email_messages_private"' })).toEqual({ databaseCode: "unknown" });
  expect(mailDatabaseFailureMetadata({ code: "PGRST116", message: "private returned row" })).toEqual({ databaseCode: "PGRST116" });
});


it.each(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "ETIMEOUT", "ETIMEDOUT"])("identifies IMAP timeout %s without private provider prose", code => {
 const error=Object.assign(new Error("private mailbox response and token"),{code,cause:{token:"secret"}});
 expect(mailSyncFailureMetadata("folders",error)).toEqual({phase:"folders",kind:"timeout",code});
});
it.each(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "ERR_TLS_CERT_ALTNAME_INVALID", "NoConnection", "ClosedAfterConnectTLS", "ClosedAfterConnectText"])("retains fixed transport code %s", code => {
 expect(mailSyncFailureMetadata("folders",Object.assign(new Error("private"),{code}))).toEqual({phase:"folders",kind:"transport",code});
});
describe("mailSyncFailureReason", () => {
  const provider = (status: number, code: string, providerStatus: number) => new MailAccountError("private provider prose", status, 120000, code, providerStatus);
  it.each([
    ["rate limit from Google", provider(503, "MAIL_PROVIDER_HTTP_429_USER_RATE_LIMIT", 429), "rate_limited"],
    ["403 rate limit", provider(503, "MAIL_PROVIDER_HTTP_403_RATE_LIMIT", 403), "rate_limited"],
    ["429 without a reason", provider(503, "MAIL_PROVIDER_HTTP_429", 429), "rate_limited"],
    ["daily limit", provider(503, "MAIL_PROVIDER_HTTP_403_DAILY_LIMIT", 403), "daily_limit"],
    ["missing consent scope", provider(503, "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS", 403), "permission_missing"],
    ["API turned off", provider(503, "MAIL_PROVIDER_HTTP_403_API_DISABLED", 403), "api_disabled"],
    ["provider outage", provider(503, "MAIL_PROVIDER_HTTP_500", 500), "provider_unavailable"],
    ["expired sign-in", new MailAccountError("private", 401), "reauth"],
    ["unreachable host", new TypeError("fetch failed", { cause: Object.assign(new Error("private"), { code: "ENOTFOUND" }) }), "network"],
    ["request timeout", new DOMException("private", "TimeoutError"), "timeout"],
    ["full disk", Object.assign(new Error("private"), { code: "ENOSPC" }), "disk_full"],
    ["full disk in the database", new Error("private", { cause: { code: "53100" } }), "disk_full"],
    ["lost lease", new Error("Mailbox lease expired."), "busy"],
    ["local database step", new Error("Unable to load existing mailbox messages."), "storage"],
    ["oversized message", new MailAccountError("private", 413), "message_too_large"],
  ] as const)("explains %s", (_label, error, reason) => {
    expect(mailSyncFailureReason("batch_read", error)).toBe(reason);
  });
  it("keeps message and unknown failures apart", () => {
    expect(mailSyncFailureReason("message_import", new Error("private"))).toBe("message_import");
    expect(mailSyncFailureReason("sent_reconciliation", new Error("private"))).toBe("storage");
    expect(mailSyncFailureReason("folders", new Error("private"))).toBe("internal");
  });
});

it.each(["private-token", "toString", "__proto__"])("discards unknown transport codes (%s)", code => {
 expect(mailSyncFailureMetadata("folders",Object.assign(new Error("private"),{code}))).toEqual({phase:"folders",kind:"internal"});
});

describe("token refresh failures", () => {
  const refused = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  it.each([
    [503, { error: "temporarily_unavailable", error_description: "private prose" }, 503, "OAUTH_REFRESH_HTTP_503_TEMPORARILY_UNAVAILABLE", "sign_in_refresh"],
    [500, "<html>not json</html>", 503, "OAUTH_REFRESH_HTTP_500", "sign_in_refresh"],
    [429, { error: "rate_limit_exceeded" }, 503, "OAUTH_REFRESH_HTTP_429", "rate_limited"],
    [403, { error: "access_denied" }, 401, "OAUTH_REFRESH_HTTP_403_ACCESS_DENIED", "reauth"],
    [400, { error: "invalid_grant" }, 401, "OAUTH_REFRESH_HTTP_400_INVALID_GRANT", "reauth"],
    [401, { error: "some-unknown-word" }, 401, "OAUTH_REFRESH_HTTP_401", "reauth"],
  ])("HTTP %i is logged by status and OAuth error only", async (status, body, appStatus, code, reason) => {
    const error = await oauthRefreshError(refused(status, body));
    expect(error).toMatchObject({ status: appStatus, code, providerStatus: status });
    const metadata = mailSyncFailureMetadata("authorization", error);
    if (appStatus === 503) expect(metadata).toEqual({ phase: "authorization", kind: "provider", code, status: 503 });
    expect(JSON.stringify(metadata)).not.toContain("private");
    expect(mailSyncFailureReason("authorization", error)).toBe(reason);
  });

  it("names a missing OAuth app as setup, not as an unexpected error", () => {
    const error = new MailAccountError("OAuth application setup is required.", 503, undefined, "OAUTH_CLIENT_MISSING");
    expect(mailSyncFailureMetadata("authorization", error)).toEqual({ phase: "authorization", kind: "setup", code: "OAUTH_CLIENT_MISSING", status: 503 });
    expect(mailSyncFailureReason("authorization", error)).toBe("app_setup");
  });

  it("drops a code that is not one of its own", () => {
    const error = new MailAccountError("x", 503, undefined, "OAUTH_REFRESH_HTTP_503_private@example.com");
    expect(mailSyncFailureMetadata("authorization", error)).toEqual({ phase: "authorization", kind: "internal", status: 503 });
  });
});
