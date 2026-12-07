import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import jaMessages from "@/messages/ja.json";
import zhMessages from "@/messages/zh-CN.json";

const imageResponses: Array<{ element: ReactElement; options: { width: number; height: number; fonts?: Array<{ name: string; weight: number }> } }> = [];

vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(element: ReactElement, options: (typeof imageResponses)[number]["options"]) {
      imageResponses.push({ element, options });
    }
  }
}));

vi.mock("node:fs/promises", () => {
  const readFile = vi.fn(async () => Buffer.from("icon"));
  return { readFile, default: { readFile } };
});

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
}

function fontFetcher(cssStatus = 200) {
  const urls: string[] = [];
  const fetcher = vi.fn(async (url: string) => {
    urls.push(url);
    if (url.startsWith("https://fonts.googleapis.com/")) {
      return {
        ok: cssStatus === 200,
        status: cssStatus,
        text: async () => "@font-face { src: url(https://fonts.gstatic.com/l/font?kit=abc&v=1) format('truetype'); }",
        arrayBuffer: async () => new ArrayBuffer(0)
      };
    }
    return { ok: true, status: 200, text: async () => "", arrayBuffer: async () => new ArrayBuffer(8) };
  });
  return { fetcher, urls };
}

describe("landing share card", () => {
  beforeEach(() => {
    imageResponses.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps each locale to its own static image path and Open Graph locale", async () => {
    const { landingShareImagePath, openGraphLocale } = await import("./landing-share-card");

    expect([landingShareImagePath("en"), landingShareImagePath("ja"), landingShareImagePath("zh-CN")])
      .toEqual(["/opengraph-image.png", "/opengraph-image-ja.png", "/opengraph-image-zh-CN.png"]);
    expect([openGraphLocale("en"), openGraphLocale("ja"), openGraphLocale("zh-CN")]).toEqual(["en_US", "ja_JP", "zh_CN"]);
  });

  it("requests a de-duplicated glyph subset and returns the TrueType file", async () => {
    const { fetchSubsetFont } = await import("./landing-share-card");
    const { fetcher, urls } = fontFetcher();

    const font = await fetchSubsetFont("Noto Serif JP", 600, "あなたのあなた", fetcher);

    expect(urls[0]).toBe("https://fonts.googleapis.com/css2?family=Noto+Serif+JP:wght@600&text=" + encodeURIComponent("あなたの"));
    expect(urls[1]).toBe("https://fonts.gstatic.com/l/font?kit=abc&v=1");
    expect(font).toMatchObject({ name: "Noto Serif JP", weight: 600, style: "normal" });
    expect(font.data.byteLength).toBe(8);
  });

  it.each([
    ["en", enMessages.landing.hero, ["Fraunces", "Noto Sans", "Noto Sans"]],
    ["ja", jaMessages.landing.hero, ["Noto Serif JP", "Noto Sans JP", "Noto Sans JP"]],
    ["zh-CN", zhMessages.landing.hero, ["Noto Serif SC", "Noto Sans SC", "Noto Sans SC"]]
  ] as const)("renders the %s hero copy with matching fonts", async (locale, hero, families) => {
    const { renderLandingShareCard, SHARE_CARD_SIZE } = await import("./landing-share-card");
    const { fetcher } = fontFetcher();

    await renderLandingShareCard(locale, fetcher);

    const [{ element, options }] = imageResponses;
    const text = textOf(element);
    expect(text).toContain(hero.eyebrow);
    expect(text).toContain(hero.title);
    expect(text).toContain(hero.subtitle);
    expect(options).toMatchObject(SHARE_CARD_SIZE);
    expect(options.fonts?.map(font => font.name)).toEqual(families);
  });

  it("falls back to the English card instead of rendering missing CJK glyphs", async () => {
    const { renderLandingShareCard } = await import("./landing-share-card");
    const { fetcher } = fontFetcher(503);

    await renderLandingShareCard("ja", fetcher);

    const [{ element, options }] = imageResponses;
    expect(textOf(element)).toContain(enMessages.landing.hero.title);
    expect(textOf(element)).not.toContain(jaMessages.landing.hero.title);
    expect(options.fonts).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("ja share card fonts unavailable"), expect.any(Error));
  });
});
