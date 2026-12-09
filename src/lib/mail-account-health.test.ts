import { expect, it } from "vitest";
import type { MailAccount } from "./email-accounts";
import { MAIL_SYNC_FAILURE_REASONS, mailAccountFailureReason, mailAccountHealth, mailStatusDate, mailSyncFailureReasonText } from "./mail-account-health";

const account: MailAccount = { id: "mail", provider: "126", transport: "imap_smtp", email: "fixture@126.com", status: "connected", sync_actions: false, import_since: "2026-10-01T00:00:00Z", last_sync_at: null, retry_at: null, last_error: null, generation: 1 };
it("distinguishes connection, first import, failures and backoff", () => {
  expect(mailAccountHealth(account)).toBe("pending");
  expect(mailAccountHealth({ ...account, last_sync_at: "2026-10-31T00:00:00Z" })).toBe("synced");
  expect(mailAccountHealth({ ...account, last_error: "failure", retry_at: "2026-11-01T00:00:00Z" }, Date.parse("2026-10-31"))).toBe("retry_wait");
  expect(mailAccountHealth({ ...account, last_error: "failure", retry_at: "2026-10-01" }, Date.parse("2026-10-31"))).toBe("sync_failed");
  expect(mailAccountHealth({ ...account, status: "reauth_required", last_error: "failure" })).toBe("reauth_required");
  expect(mailAccountHealth({ ...account, enabled: false })).toBe("paused");
  expect(mailStatusDate("not-a-date", true)).toBe("暂无记录");
});

it("explains a failed sync only while it is the account's state", () => {
  const failed = { ...account, last_error: "failure", retry_at: "2026-11-01T00:00:00Z", last_error_reason: "disk_full" };
  expect(mailAccountFailureReason(failed, Date.parse("2026-10-31"))).toBe("disk_full");
  expect(mailAccountFailureReason({ ...failed, last_error: null, last_sync_at: "2026-10-31T00:00:00Z" })).toBeNull();
  // A reason this version doesn't know, from a newer one, falls back to the plain status.
  expect(mailAccountFailureReason({ ...failed, last_error_reason: "from_a_newer_version" }, Date.parse("2026-10-31"))).toBeNull();
  expect(mailAccountFailureReason({ ...failed, last_error_reason: null }, Date.parse("2026-10-31"))).toBeNull();
});

it("has an explanation in every language for every reason", () => {
  for (const reason of MAIL_SYNC_FAILURE_REASONS)
    for (const language of [false, true, "ja"] as const) expect(mailSyncFailureReasonText(reason, language)).toMatch(/\S/);
  expect(mailSyncFailureReasonText("disk_full", false)).toMatch(/Free up space/);
});
