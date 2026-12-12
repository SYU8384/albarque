import { describe, expect, it } from "vitest";
import { isNewerVersion, statusLocale, statusText, statusWindowHtml } from "./status-window.mjs";

describe("statusLocale", () => {
  it("uses the app's language, then the system's, then English", () => {
    expect(statusLocale("zh-CN", ["ja-JP"])).toBe("zh");
    expect(statusLocale(null, ["ja-JP", "en-US"])).toBe("ja");
    expect(statusLocale(undefined, ["fr-FR", "en-GB"])).toBe("en");
    expect(statusLocale(null, ["fr-FR"])).toBe("en");
  });
});

describe("isNewerVersion", () => {
  it("tells a start after an update from a first start or an older build", () => {
    expect(isNewerVersion("0.1.8", "0.1.7")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.12")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.2.0-beta.3")).toBe(true);
    expect(isNewerVersion("0.2.0-beta.4", "0.2.0-beta.3")).toBe(true);
    expect(isNewerVersion("0.1.7", "0.1.7")).toBe(false);
    expect(isNewerVersion("0.1.6", "0.1.7")).toBe(false);
    expect(isNewerVersion("0.2.0-beta.1", "0.2.0")).toBe(false);
    expect(isNewerVersion("0.1.7", null)).toBe(false);
  });
});

describe("status window", () => {
  it("says whether Albarque reopens after installing", () => {
    expect(statusText({ kind: "installing", version: "0.1.8", restart: true }, "en")).toEqual({
      title: "Updating Albarque to 0.1.8…",
      detail: "Albarque opens again by itself when it's done. This can take up to a minute."
    });
    expect(statusText({ kind: "installing", version: "0.1.8", restart: false }, "en").detail).toMatch(/closes when it's done/);
    expect(statusText({ kind: "updated", version: "0.1.8" }, "ja").title).toBe("Albarque を 0.1.8 に更新しました");
    expect(statusText({ kind: "starting" }, "zh")).toEqual({ title: "正在启动 Albarque…", detail: "" });
  });

  it("runs no script and escapes its text", () => {
    const html = statusWindowHtml({ kind: "installing", version: "<b>1</b>", restart: true }, "en", "javascript:alert(1)");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>1</b>");
    expect(html).not.toContain("javascript:");
    expect(statusWindowHtml({ kind: "starting" }, "zh", "data:image/png;base64,AAAA")).toContain('<html lang="zh-CN">');
  });
});
