import { describe, expect, it } from "vitest";
import {
  detectEmailLanguage,
  greetingTemplateFor,
  namePlaceholderFor,
  normalizeEmailLanguage
} from "./email-language";

describe("detectEmailLanguage", () => {
  it("detects Japanese when kana is present, even with kanji mixed in", () => {
    expect(detectEmailLanguage({ subject: "ご連絡", text: "お世話になっております。来週の件です。" })).toBe("ja");
  });

  it("detects Chinese when only ideographs are present", () => {
    expect(detectEmailLanguage({ subject: "文件确认", text: "收到您标注的文件，逐条确认如下。" })).toBe("zh");
  });

  it("detects Korean from hangul", () => {
    expect(detectEmailLanguage({ subject: "안녕하세요", text: "다음 주 회의 건입니다." })).toBe("ko");
  });

  it("detects English for Latin-dominant text", () => {
    expect(detectEmailLanguage({ subject: "Meeting next week", text: "Does Tuesday work for you?" })).toBe("en");
  });

  it("falls back to the workspace language for empty input", () => {
    expect(detectEmailLanguage({ subject: "", text: "" }, "ja")).toBe("ja");
  });

  it("falls back to en when neither sample nor fallback carries a signal", () => {
    expect(detectEmailLanguage({ subject: "12345 !!!", text: "" })).toBe("en");
    expect(detectEmailLanguage({ subject: "", text: "" }, " ")).toBe("en");
  });
});

describe("normalizeEmailLanguage", () => {
  it("normalizes case and separators", () => {
    expect(normalizeEmailLanguage("ZH_cn")).toBe("zh-cn");
    expect(normalizeEmailLanguage("")).toBe("");
    expect(normalizeEmailLanguage(null)).toBe("");
  });
});

describe("greetingTemplateFor", () => {
  it("returns the built-in template per language", () => {
    expect(greetingTemplateFor("ja")).toBe("{name}様");
    expect(greetingTemplateFor("zh")).toBe("{name}，您好");
    expect(greetingTemplateFor("fr")).toBe("Hi {name},");
  });

  it("prefers user overrides", () => {
    expect(greetingTemplateFor("ja", { ja: "{name}先生" })).toBe("{name}先生");
  });
});

describe("namePlaceholderFor", () => {
  it("returns localized placeholder tokens", () => {
    expect(namePlaceholderFor("ja")).toBe("[名前]");
    expect(namePlaceholderFor("zh")).toBe("[姓名]");
    expect(namePlaceholderFor("en")).toBe("[Name]");
    expect(namePlaceholderFor("de")).toBe("[Name]");
  });
});
