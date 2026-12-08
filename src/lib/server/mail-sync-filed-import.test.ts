// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import { filedImportOptions } from "./mail-sync";
import { syncImportPlacement } from "./email-search-import";

const item = (flags: string[]) => ({ id: "1", flags });

describe("mail found outside the provider's Inbox", () => {
  it("is filed for Gmail mail without the INBOX label", () => {
    expect(syncImportPlacement("gmail_api", "all", ["CATEGORY_UPDATES"])).toBe("archived");
    expect(syncImportPlacement("gmail_api", "all", ["INBOX", "UNREAD"])).toBe("inbox");
    expect(filedImportOptions("gmail_api", "all", item(["Label_1"]))).toEqual({ searchImport: { placement: "archived", origin: "filed" } });
    expect(filedImportOptions("gmail_api", "all", item(["INBOX"]))).toEqual({});
  });

  it("is filed for Outlook and IMAP mail outside the Inbox folder", () => {
    for (const transport of ["graph", "imap_smtp"]) {
      expect(filedImportOptions(transport, "archive", item([]))).toEqual({ searchImport: { placement: "archived", origin: "filed" } });
      expect(filedImportOptions(transport, "custom", item(["\\Seen"]))).toEqual({ searchImport: { placement: "archived", origin: "filed" } });
      expect(filedImportOptions(transport, "all", item([]))).toEqual({ searchImport: { placement: "archived", origin: "filed" } });
      expect(filedImportOptions(transport, "inbox", item([]))).toEqual({});
    }
  });

  it("leaves sent mail to the usual import", () => {
    expect(filedImportOptions("imap_smtp", "sent", item([]))).toEqual({});
    expect(filedImportOptions("gmail_api", "all", item(["SENT"]))).toEqual({});
  });
});
