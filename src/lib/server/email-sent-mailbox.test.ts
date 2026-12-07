import { describe, expect, it, vi } from "vitest";
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("tests pass a db"); } }));
import { listMailboxSentMessages, mailboxSentItems, type OutgoingMessageRow, type SentDraftLineage } from "./email-sent-mailbox";

const accountId = "00000000-0000-4000-8000-000000000010";
const row = (patch: Partial<OutgoingMessageRow> = {}): OutgoingMessageRow => ({
  id: "msg-1", account_id: accountId, provider: "outlook", sender: "me@example.com",
  recipients: ["friend@example.com"], cc: ["cc@example.com"], bcc: [], subject: "Lunch",
  text_body: "See you at noon.", received_at: "2026-11-11T09:00:00.000Z",
  message_id: "<abc@outlook.example>", gmail_message_id: null, resend_email_id: "imap:1",
  attachment_summaries: [{ filename: "menu.pdf", contentType: "application/pdf", size: 12 }],
  triage_disposition: "inbox", triage_queue: "done", ...patch,
});
const draft = (patch: Partial<SentDraftLineage> = {}): SentDraftLineage => ({
  id: "draft-1", account_id: accountId, sent_message_id: null, subject: "Other",
  to_emails: ["someone@example.com"], updated_at: "2026-11-01T00:00:00.000Z", ...patch,
});

describe("mailboxSentItems", () => {
  it("maps mail sent from another app to a read-only Sent row", () => {
    expect(mailboxSentItems([row()], [])).toEqual([expect.objectContaining({
      id: "mailbox-sent:msg-1", origin: "mailbox", accountId, provider: "outlook", fromEmail: "me@example.com",
      toEmail: "friend@example.com", toEmails: ["friend@example.com"], ccEmails: ["cc@example.com"],
      subject: "Lunch", suggestedReply: "See you at noon.", state: "sent", sentAt: "2026-11-11T09:00:00.000Z",
      attachments: [expect.objectContaining({ filename: "menu.pdf", size: 12 })],
    })]);
  });

  it("hides system-hidden and trashed mail", () => {
    expect(mailboxSentItems([row({ triage_disposition: "system_hidden" }), row({ id: "msg-2", triage_queue: "trash" })], [])).toEqual([]);
  });

  it.each([
    ["the sent-review snapshot header", { message_id: "<albarque-review-draft-1>" }, {}],
    ["the Albarque snapshot key", { resend_email_id: "albarque-sent:draft-1" }, {}],
    ["the account send receipt key", { resend_email_id: `account-sent:${accountId}:account:${accountId}:native-9` }, { sent_message_id: `account:${accountId}:native-9` }],
    ["the legacy Gmail receipt key", { resend_email_id: "gmail:g-1" }, { sent_message_id: "g-1", account_id: null }],
    ["the SMTP Message-ID", { message_id: "<smtp-id@example.com>" }, { sent_message_id: "smtp-id@example.com" }],
    ["the account-native Gmail id", { gmail_message_id: "native-9" }, { sent_message_id: `account:${accountId}:native-9` }],
  ])("excludes Albarque sends matched by %s", (_label, messagePatch, draftPatch) => {
    expect(mailboxSentItems([row(messagePatch)], [draft(draftPatch)])).toEqual([]);
  });

  it("excludes provider copies linked through mailbox provider mappings", () => {
    expect(mailboxSentItems([row()], [draft()], new Set(["msg-1"]))).toEqual([]);
  });

  it("treats a same-account copy with matching subject and recipients near the send time as the Albarque send", () => {
    const match = draft({ subject: " lunch ", to_emails: ["Friend@Example.com"], sentAt: "2026-11-11T09:05:00.000Z" });
    expect(mailboxSentItems([row()], [match])).toEqual([]);
  });

  it("keeps similar mail that was sent at a different time, to other people, or from another account", () => {
    const base = { subject: "Lunch", to_emails: ["friend@example.com"] };
    expect(mailboxSentItems([row()], [draft({ ...base, sentAt: "2026-11-11T10:00:00.000Z" })])).toHaveLength(1);
    expect(mailboxSentItems([row()], [draft({ ...base, to_emails: ["other@example.com"], sentAt: "2026-11-11T09:01:00.000Z" })])).toHaveLength(1);
    expect(mailboxSentItems([row()], [draft({ ...base, account_id: "00000000-0000-4000-8000-000000000099", sentAt: "2026-11-11T09:01:00.000Z" })])).toHaveLength(1);
  });

  it("caps very long bodies", () => {
    const [item] = mailboxSentItems([row({ text_body: "x".repeat(25_000) })], []);
    expect(item.suggestedReply.length).toBeLessThan(20_010);
  });
});

describe("listMailboxSentMessages", () => {
  function fakeDb(messages: OutgoingMessageRow[], links: Array<{ account_id: string; provider_id: string; message_id: string }>) {
    const calls: Array<{ table: string; filters: unknown[][] }> = [];
    const db = {
      from(table: string) {
        const entry = { table, filters: [] as unknown[][] };
        calls.push(entry);
        const chain: Record<string, unknown> = {};
        for (const name of ["select", "eq", "in", "order", "limit"]) chain[name] = (...args: unknown[]) => { entry.filters.push([name, ...args]); return chain; };
        chain.then = (resolve: (value: unknown) => void) => resolve({ data: table === "email_messages" ? messages : links, error: null });
        return chain;
      },
    };
    return { db: db as never, calls };
  }

  it("reads only the owner's outgoing mail and drops copies mapped to an Albarque send", async () => {
    const { db, calls } = fakeDb([row(), row({ id: "msg-2", subject: "Hello", message_id: "<x@y>" })], [
      { account_id: accountId, provider_id: "native-9", message_id: "msg-1" },
      { account_id: "other-account", provider_id: "native-9", message_id: "msg-2" },
    ]);
    const items = await listMailboxSentMessages("user-1", [draft({ sent_message_id: `account:${accountId}:native-9` })], db);
    expect(items.map(item => item.id)).toEqual(["mailbox-sent:msg-2"]);
    expect(calls[0].filters).toEqual(expect.arrayContaining([["eq", "user_id", "user-1"], ["eq", "direction", "outgoing"]]));
    expect(calls[1]).toMatchObject({ table: "email_provider_messages" });
    expect(calls[1].filters).toEqual(expect.arrayContaining([["eq", "user_id", "user-1"], ["in", "provider_id", ["native-9"]]]));
  });

  it("skips the provider mapping lookup when no Albarque send has a native id", async () => {
    const { db, calls } = fakeDb([row()], []);
    await expect(listMailboxSentMessages("user-1", [], db)).resolves.toHaveLength(1);
    expect(calls.map(call => call.table)).toEqual(["email_messages"]);
  });
});
