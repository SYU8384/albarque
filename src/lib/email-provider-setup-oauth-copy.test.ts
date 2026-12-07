import { describe, expect, it } from "vitest";
import { mailOAuthMessage } from "./email-provider-setup";

const outcomes = ["connected", "configuration_required", "setup_required", "disabled", "cancelled", "admin_consent_required", "session_expired", "authorization_failed", "offline_access_required", "address_required", "identity_failed", "account_save_failed", "error"];

describe("mailOAuthMessage", () => {
  it.each(outcomes)("has Japanese copy for %s, distinct from English and Chinese", outcome => {
    const ja = mailOAuthMessage(outcome, "ja");
    expect(ja).toMatch(/[぀-ヿ]/);
    expect(ja).not.toBe(mailOAuthMessage(outcome, "en"));
    expect(ja).not.toBe(mailOAuthMessage(outcome, "zh-CN"));
  });
  it("keeps the older boolean form for Chinese", () => {
    expect(mailOAuthMessage("connected", true)).toBe(mailOAuthMessage("connected", "zh-CN"));
    expect(mailOAuthMessage("connected", false)).toBe(mailOAuthMessage("connected", "en"));
  });
  it("falls back to the generic error in each language", () => {
    expect(mailOAuthMessage("unknown", "ja")).toBe(mailOAuthMessage("error", "ja"));
  });
});
