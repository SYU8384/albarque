import { describe, expect, it } from "vitest";
import { defaultsForProvider } from "./smtp-relay";
describe("legacy SMTP provider routing", () => {
  it.each(["qq", "163", "126", "imap"] as const)(
    "does not route %s credentials to Gmail",
    (provider) =>
      expect(() => defaultsForProvider(provider)).toThrow("account adapter"),
  );
  it("retains the explicit Gmail and Outlook destinations", () => {
    expect(defaultsForProvider("gmail").smtpHost).toBe("smtp.gmail.com");
    expect(defaultsForProvider("outlook").smtpHost).toBe(
      "smtp-mail.outlook.com",
    );
  });
});
