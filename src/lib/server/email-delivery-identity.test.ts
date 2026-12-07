import { describe, expect, it, vi } from "vitest";
import { emailDeliveryKey, loadEmailDeliveryCopies, findEmailDeliverySource } from "./email-delivery-identity";
import type { EmailMessageRow } from "./email-service-types";

const row: EmailMessageRow = {
  id: "one", user_id: "owner", account_id: "account-a", sender: "Sender <sender@example.com>",
  recipients: ["a@example.com"], subject: "Please reply", text_body: "The same original content.",
  message_id: "<original@example.com>", references_header: [], attachment_summaries: [], received_at: "2026-11-07T10:00:00Z",
};
describe("verified delivery identity", () => {
  it("matches copies across accounts independently of recipients and read status", () => {
    expect(emailDeliveryKey(row)).toBe(emailDeliveryKey({ ...row, id: "two", account_id: "account-b", recipients: ["b@example.com"], opened_at: row.received_at }));
    expect(emailDeliveryKey(row)).toBe(emailDeliveryKey({ ...row, message_id: "original@example.com" }));
  });
  it.each([
    { user_id: "another-owner" }, { message_id: "<different@example.com>" },
    { sender: "Other <other@example.com>" }, { text_body: "Different content" },
    { subject: "Different request" }, { attachment_summaries: [{ filename: "contract.pdf", contentType: "application/pdf", sizeBytes: 100 }] },
  ])("preserves tenant, source and content boundaries for %o", patch => {
    expect(emailDeliveryKey({ ...row, ...patch })).not.toBe(emailDeliveryKey(row));
  });
  it("keeps mail with missing identity or content separate", () => {
    expect(emailDeliveryKey({ ...row, message_id: "" })).toBeUndefined();
    expect(emailDeliveryKey({ ...row, text_body: "" })).toBeUndefined();
  });
  it("loads off-page copies with owner and selected-account boundaries", async () => {
    const duplicate = { ...row, id: "off-page", account_id: "account-b", opened_at: row.received_at };
    const others = [row, duplicate, { ...duplicate, id: "foreign", user_id: "another-owner" },
      { ...duplicate, id: "different-body", account_id: "account-c", text_body: "Different request" }];
    const calls: unknown[][] = [];
    function database() {
      return { from: (table: string) => {
        const query = {
          select: () => query,
          eq: (column: string, value: string) => { calls.push([table, column, value]); return query; },
          in: (column: string, values: string[]) => { calls.push([table, column, values]); return query; },
          order: () => query,
          range: async () => ({ data: others, error: null }),
          then: (resolve: (value: unknown) => void) => resolve({ data: [
            { id: "account-a", email: "a@example.com" }, { id: "account-b", email: "b@example.com" },
          ], error: null }),
        };
        return query;
      } };
    }
    const result = await loadEmailDeliveryCopies("owner", [row], database() as never);
    expect(result.get(emailDeliveryKey(row)!)).toEqual([
      expect.objectContaining({ id: "one", accountEmail: "a@example.com", isUnread: true }),
      expect.objectContaining({ id: "off-page", accountEmail: "b@example.com", isUnread: false }),
    ]);
    expect(calls).toContainEqual(["email_messages", "user_id", "owner"]);
    expect(calls).toContainEqual(["email_accounts", "user_id", "owner"]);
    const scoped = await loadEmailDeliveryCopies("owner", [row], database() as never, ["account-a"]);
    expect(scoped.size).toBe(0);
    expect(calls).toContainEqual(["email_messages", "account_id", ["account-a"]]);
  });
  it("avoids lookups for mail without a verified delivery identity", async () => {
    const from = vi.fn();
    expect(await loadEmailDeliveryCopies("owner", [{ ...row, message_id: "" }], { from } as never)).toEqual(new Map());
    expect(from).not.toHaveBeenCalled();
  });
});

describe("archived delivery source recovery", () => {
  function database(rows: EmailMessageRow[], fail = false) {
    const eq = vi.fn();
    const range = vi.fn(async (start: number, end: number) => ({
      data: rows.slice(start, end + 1), error: fail ? { message: "Unavailable" } : null,
    }));
    const query = { select: () => query, eq: (key: string, value: string) => { eq(key, value); return query; }, order: () => query, range };
    return { db: { from: () => query }, eq, range };
  }
  it("finds the original beyond the first page and verifies owner, subject and content identity", async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ ...row, id: String(index), message_id: "<other-" + index + "@example.com>" }));
    const fixture = database([...rows, row]);
    expect(await findEmailDeliverySource("owner", emailDeliveryKey(row)!, row.subject, fixture.db as never)).toBe(row.id);
    expect(fixture.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(fixture.eq).toHaveBeenCalledWith("subject", row.subject);
    expect(fixture.range).toHaveBeenCalledTimes(2);
  });
  it("does not guess from a matching subject or accept another owner's row", async () => {
    const fixture = database([{ ...row, user_id: "foreign" }, { ...row, id: "same-subject", text_body: "Another email" }]);
    expect(await findEmailDeliverySource("owner", emailDeliveryKey(row)!, row.subject, fixture.db as never)).toBeUndefined();
  });
  it("supports older localized no-subject display labels", async () => {
    const empty = { ...row, subject: "" };
    const fixture = database([empty]);
    expect(await findEmailDeliverySource("owner", emailDeliveryKey(empty)!, "（件名なし）", fixture.db as never)).toBe(row.id);
    expect(fixture.eq).toHaveBeenCalledWith("subject", "");
  });
  it("reports database failures for a retry", async () => {
    const fixture = database([], true);
    await expect(findEmailDeliverySource("owner", emailDeliveryKey(row)!, row.subject, fixture.db as never)).rejects.toThrow("Unable to find the original email.");
  });
});
