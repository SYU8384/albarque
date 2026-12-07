import { afterEach, expect, it, vi } from "vitest";
import { smtpSenderCheckPendingReason, smtpSenderCheckSubject } from "@/lib/smtp-sender-check";
import { reconcileRecentSmtpSenderChecks, smtpSenderCheckKind, smtpSenderCheckText } from "./smtp-sender-check-triage";

const apply = vi.hoisted(() => vi.fn());
vi.mock("./email-triage-mutations", () => ({ applyEmailTriageUpdate: apply }));
const key = "fixture-only";
const owner = "owner";
const sender = "privacy@example.org";
const oldBody = "Your outgoing server accepted this sender check if you receive this message.";
const sample = { sender, subject: smtpSenderCheckSubject, recipients: [sender] };

afterEach(() => { vi.unstubAllEnvs(); apply.mockReset(); });

it("authenticates a new check only for its actual owner and sender", () => {
  const signed = { ...sample, textBody: smtpSenderCheckText(owner, sender, key) };
  expect(smtpSenderCheckKind(owner, signed, key)).toBe("signed");
  expect(smtpSenderCheckKind("other", signed, key)).toBeUndefined();
  expect(smtpSenderCheckKind(owner, { ...signed, sender: "other@example.org", recipients: ["other@example.org"] }, key)).toBeUndefined();
  expect(smtpSenderCheckKind(owner, { ...signed, recipients: ["other@example.org"] }, key)).toBeUndefined();
  expect(smtpSenderCheckKind(owner, { ...signed, textBody: signed.textBody + "x" }, key)).toBeUndefined();
  expect(smtpSenderCheckKind(owner, { ...signed, gmailLabels: ["SPAM"] }, key)).toBeUndefined();
});

it("requires complete self-delivery evidence for unsigned legacy checks", () => {
  const legacy = { ...sample, textBody: oldBody, direction: "outgoing", gmailLabels: ["SENT", "INBOX"] };
  expect(smtpSenderCheckKind(owner, legacy, key)).toBe("legacy");
  expect(smtpSenderCheckKind(owner, { ...legacy, gmailLabels: ["INBOX"] }, key)).toBeUndefined();
  expect(smtpSenderCheckKind(owner, { ...legacy, textBody: "Just the same subject." }, key)).toBeUndefined();
});

it("restores old automatic archives as Medium review and respects owner confirmations", async () => {
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", key);
  const stored = {
    ...sample, text_body: oldBody, direction: "outgoing", gmail_labels: ["SENT", "INBOX"],
    triage_disposition: "archived", triage_reason: "Automatic conversation: resolved — no reply expected",
    triage_source: "system", triage_user_locked_fields: [], triage_updated_at: "2026-12-03T00:00:00Z",
  };
  const records = [
    { ...stored, id: "restore" },
    { ...stored, id: "confirmed", triage_source: "user" },
    { ...stored, id: "locked", triage_user_locked_fields: ["disposition"] },
    { ...stored, id: "gmail-archive", triage_reason: "Archived in Gmail." },
    { ...stored, id: "unknown", sender: "unknown@example.org", recipients: ["unknown@example.org"] },
    { ...stored, id: "signed", text_body: smtpSenderCheckText(owner, sender, key), triage_disposition: "inbox" },
  ];
  const ownerFilters: unknown[] = [];
  const from = vi.fn((table: string) => {
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { if (column === "user_id") ownerFilters.push(value); return query; },
      not: () => query, in: () => query, gte: () => query, neq: () => query, order: () => query,
      limit: async () => ({ data: records }),
      then: (resolve: (value: unknown) => void) => resolve({ data: table === "email_sending_identities" ? [{ email: sender }] : records }),
    };
    return query;
  });
  const db = { from } as never;
  await reconcileRecentSmtpSenderChecks(owner, db);
  expect(ownerFilters).toEqual([owner, owner]);
  expect(apply.mock.calls.map(call => call[1])).toEqual(["restore", "signed"]);
  expect(apply).toHaveBeenCalledWith(owner, "restore", {
    queue: "review", priority: "medium", disposition: "inbox", reason: smtpSenderCheckPendingReason,
    expectedUpdatedAt: stored.triage_updated_at,
  }, "system", db);
});
