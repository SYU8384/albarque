import { describe, expect, it } from "vitest";
import { isLocalePreference, resolveLocale } from "./preferences";

describe("preferences", () => {
  describe("isLocalePreference", () => {
    it("accepts supported locale preferences", () => {
      expect(isLocalePreference("auto")).toBe(true);
      expect(isLocalePreference("en")).toBe(true);
      expect(isLocalePreference("zh-CN")).toBe(true);
      expect(isLocalePreference("ja")).toBe(true);
    });

    it("rejects unsupported values", () => {
      expect(isLocalePreference("fr")).toBe(false);
      expect(isLocalePreference("zh-TW")).toBe(false);
      expect(isLocalePreference(null)).toBe(false);
      expect(isLocalePreference(undefined)).toBe(false);
      expect(isLocalePreference(123)).toBe(false);
    });
  });

  describe("resolveLocale", () => {
    it("returns explicit locales directly", () => {
      expect(resolveLocale("en")).toBe("en");
      expect(resolveLocale("zh-CN")).toBe("zh-CN");
      expect(resolveLocale("ja", "zh-CN")).toBe("ja");
    });

    it("falls back to browser locale when preference is auto", () => {
      expect(resolveLocale("auto", "zh-CN")).toBe("zh-CN");
      expect(resolveLocale("auto", "en-US")).toBe("en");
      expect(resolveLocale("auto", "zh-TW")).toBe("zh-CN");
      expect(resolveLocale("auto", "ja-JP")).toBe("ja");
      expect(resolveLocale("auto", "fr-FR, en;q=0.4, ja-JP;q=0.8")).toBe("ja");
      expect(resolveLocale("auto", "ja;q=0, zh-CN;q=0.9")).toBe("zh-CN");
    });

    it("falls back to English when browser locale is unknown", () => {
      expect(resolveLocale("auto", "fr-FR")).toBe("en");
      expect(resolveLocale("auto", undefined)).toBe("en");
    });
  });
});
