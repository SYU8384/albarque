// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveContentLanguageOverride } from "./locale-resolution";
import { defaultUpdatesPreferences } from "@/lib/updates-policy";

function mockDb(row: { locale?: string | null; connected_preferences?: unknown } | null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: row }),
        }),
      }),
    }),
  };
}

describe("resolveContentLanguageOverride", () => {
  it("includes the app locale in the default output language", async () => {
    const res = await resolveContentLanguageOverride(
      mockDb({ locale: "en", connected_preferences: { ...defaultUpdatesPreferences, languageMode: "product" } }),
      "user-1",
      { localePreference: "en" },
      { subject: "件名", text: "森田さん、確認しました。" },
    );
    expect(res).toEqual({ locale: "en", outputLanguage: "en" });
  });

  it("resolves source email language when languageMode is source", async () => {
    const res = await resolveContentLanguageOverride(
      mockDb({ locale: "en", connected_preferences: { ...defaultUpdatesPreferences, languageMode: "source" } }),
      "user-1",
      { localePreference: "en" },
      { subject: "件名", text: "森田さん、人民日報データベースの照合結果を確認しました。" },
    );
    expect(res).toEqual({ locale: "ja", outputLanguage: "ja" });
  });

  it("detects the authored language without reading quoted replies", async () => {
    const res = await resolveContentLanguageOverride(
      mockDb({ locale: "ja", connected_preferences: { ...defaultUpdatesPreferences, languageMode: "source" } }),
      "user-1",
      { localePreference: "ja" },
      { subject: "Re: Meeting", text: "The meeting is confirmed for Thursday.\n\nOn Oct 13, 2026, Hale <hale@example.org> wrote:\n> 森田さん、確認しました。" },
    );
    expect(res).toEqual({ locale: "en", outputLanguage: "en" });
  });

  it("handles designated languages including non-app locales", async () => {
    const zh = await resolveContentLanguageOverride(
      mockDb({ locale: "en", connected_preferences: { ...defaultUpdatesPreferences, languageMode: "designated", language: "zh-CN" } }),
      "user-1",
      { localePreference: "en" },
      { subject: "Subject", text: "English text" },
    );
    expect(zh).toEqual({ locale: "zh-CN", outputLanguage: "zh-CN" });

    const fr = await resolveContentLanguageOverride(
      mockDb({ locale: "en", connected_preferences: { ...defaultUpdatesPreferences, languageMode: "designated", language: "fr" } }),
      "user-1",
      { localePreference: "en" },
      { subject: "Subject", text: "English text" },
    );
    expect(fr?.locale).toBeUndefined();
    expect(fr?.outputLanguage).toBe("fr");
    expect(fr?.instruction).toContain("French");
  });
});
