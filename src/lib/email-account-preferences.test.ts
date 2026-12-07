import { describe, expect, it } from "vitest";
import { mergeAccountDraftingPreferences, normalizeAccountDraftingOverrides } from "./email-account-preferences";
import { normalizeEmailDraftingPreferences, resolveReplyStyle } from "./email-drafting-preferences";
import { MAIL_ACCOUNT_FIELDS } from "./email-accounts";
describe("account drafting defaults", () => {
  it("keeps the account-list projection credential-free", () => {
    expect(MAIL_ACCOUNT_FIELDS).not.toMatch(/credential|password|token|provider_subject|lease_id/);
    expect(MAIL_ACCOUNT_FIELDS).toContain("aiEnabled:ai_enabled");
  });
  it("inherits defaults, then account language settings, then correspondent rules", () => {
    const shared = normalizeEmailDraftingPreferences({ signatureName: "Personal", languageOverrides: { ja: { signatureName: "Shared JA" } }, senderOverrides: { "colleague@example.com": { ja: { closingPhrase: "Correspondent closing" } } } });
    const custom = mergeAccountDraftingPreferences(shared, { signatureName: "Work", tone: "formal", languageOverrides: { ja: { signatureName: "Work JA" } } });
    expect(resolveReplyStyle(custom, "ja", "colleague@example.com")).toMatchObject({ signatureName: "Work JA", closingPhrase: "Correspondent closing", tone: "formal" });
    expect(mergeAccountDraftingPreferences(shared, null)).toBe(shared);
    expect(shared.signatureName).toBe("Personal");
    const accountDefaults = mergeAccountDraftingPreferences(shared, { signatureName: "Account name", closingPhrase: "Account closing" });
    expect(resolveReplyStyle(accountDefaults, "ja")).toMatchObject({ signatureName: "Account name", closingPhrase: "Account closing" });
  });
  it("keeps sparse overrides sparse and supports an explicitly empty signature", () => {
    expect(normalizeAccountDraftingOverrides({ signatureName: "" })).toEqual({ signatureName: "" });
    expect(normalizeAccountDraftingOverrides(null)).toBeNull();
    expect(() => normalizeAccountDraftingOverrides({ encrypted_credentials: "bad" })).toThrow();
    expect(() => normalizeAccountDraftingOverrides({ fontSizePx: "14" })).toThrow();
  });
});
