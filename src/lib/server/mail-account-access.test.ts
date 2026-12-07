// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("./secret-crypto", () => ({ decryptSecret: (value: string) => value }));
import { credentialsReadOnly, mailAccountReadOnly } from "./mail-account-access";
import { mailCapabilities } from "@/lib/email-accounts";

describe("Outlook read-only accounts", () => {
  it.each([
    [{ readOnly: true }, true],
    [{ scopes: "openid email offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read" }, true],
    [{ scopes: "openid email offline_access User.Read Mail.Read" }, true],
    [{ scopes: "https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send" }, false],
    [{ scopes: "Mail.ReadWrite Mail.Send" }, false],
    [{ scopes: "Mail.Send.Shared Mail.Read" }, false],
    [{}, false],
    [{ scopes: "" }, false],
  ])("reads %j as read-only: %s", (credentials, expected) => {
    expect(credentialsReadOnly(credentials)).toBe(expected);
  });
  it("applies only to Graph accounts with stored credentials", () => {
    const readOnly = JSON.stringify({ readOnly: true });
    expect(mailAccountReadOnly({ transport: "graph", encrypted_credentials: readOnly })).toBe(true);
    expect(mailAccountReadOnly({ transport: "gmail_api", encrypted_credentials: readOnly })).toBe(false);
    expect(mailAccountReadOnly({ transport: "graph", encrypted_credentials: null })).toBe(false);
    expect(mailAccountReadOnly({ transport: "graph", encrypted_credentials: "not json" })).toBe(false);
  });
  it("turns sending off only for read-only Graph capabilities", () => {
    expect(mailCapabilities("graph", { readOnly: true }).send).toBe(false);
    expect(mailCapabilities("graph").send).toBe(true);
    expect(mailCapabilities("imap_smtp", { readOnly: true }).send).toBe(true);
  });
});
