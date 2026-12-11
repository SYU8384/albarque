import { describe, expect, it } from "vitest";
import { ManifestError, validateManifest, type ExtensionManifest } from "./manifest";
import { checkRecord, recordSchema } from "./records";
import { imageTypeOf, joinMediaIds, lookBack, mediaIds, monthsBefore, parseRichText, richTextPlain, serializeRichText } from "./journal";
import { diaryExtension } from "./bundled/diary";

const clone = <T,>(value: T): T => structuredClone(value);
const problems = (manifest: unknown) => {
  try { validateManifest(manifest); return []; } catch (error) { return (error as ManifestError).problems; }
};
const entries = diaryExtension.collections[0];
const PHOTO = "m_0123456789abcdef01234567.jpg";

describe("Diary", () => {
  it("passes the same validation as an outside package", () => {
    expect(problems(diaryExtension)).toEqual([]);
  });

  it("is never offered in chat: Alba reads it only through the opt-in companion", () => {
    expect(diaryExtension.tools).toEqual([]);
    expect(diaryExtension.companion).toBeDefined();
  });

  it("ships 8 templates, each in English, Chinese and Japanese", () => {
    expect(diaryExtension.templates).toHaveLength(8);
    for (const t of diaryExtension.templates!) expect(Object.keys(t.label).sort()).toEqual(["en", "ja", "zh-CN"]);
  });
});

describe("rich text", () => {
  it("keeps blocks and drops what isn't text", () => {
    const doc = parseRichText(JSON.stringify({ v: 1, blocks: [{ t: "h", text: "Kyoto" }, { t: "todo", text: "Call Ken\u0007", done: true }, { t: "li", text: "Tea", extra: "<b>" }] }));
    expect(doc?.blocks).toEqual([{ t: "h", text: "Kyoto" }, { t: "todo", text: "Call Ken", done: true }, { t: "li", text: "Tea" }]);
  });

  it("refuses markup and unknown block types", () => {
    expect(parseRichText(JSON.stringify({ v: 1, blocks: [{ t: "html", text: "<script>" }] }))).toBeNull();
    expect(parseRichText({ blocks: [] })).toBeNull();
  });

  it("turns plain text into paragraphs, and stores nothing for an empty page", () => {
    expect(parseRichText("Line one\nLine two")?.blocks.map((b) => b.text)).toEqual(["Line one", "Line two"]);
    expect(serializeRichText({ v: 1, blocks: [{ t: "h", text: "  " }, { t: "p", text: "" }] })).toBeNull();
  });

  it("reads as plain text for lists, search and exports", () => {
    const value = serializeRichText({ v: 1, blocks: [{ t: "h", text: "Good things" }, { t: "li", text: "Sun" }, { t: "todo", text: "Book", done: false }] });
    expect(richTextPlain(value)).toBe("Good things\n• Sun\n☐ Book");
    expect(richTextPlain(value, 8)).toBe("Good th…");
  });

  it("is checked like any other field when a record is saved", () => {
    const ok = checkRecord(entries, { date: "2026-12-10", body: "Hello" });
    expect(ok.ok && JSON.parse(String(ok.value.body))).toEqual({ v: 1, blocks: [{ t: "p", text: "Hello" }] });
    const bad = checkRecord(entries, { date: "2026-12-10", body: { v: 2 } });
    expect(bad.ok).toBe(false);
  });
});

describe("media fields", () => {
  it("hold up to 12 host-made ids and nothing else", () => {
    expect(checkRecord(entries, { date: "2026-12-10", photos: `${PHOTO}, ${PHOTO}` })).toEqual({ ok: true, value: expect.objectContaining({ photos: PHOTO }) });
    expect(checkRecord(entries, { date: "2026-12-10", photos: "../../etc/passwd" }).ok).toBe(false);
    expect(checkRecord(entries, { date: "2026-12-10", photos: Array.from({ length: 13 }, (_, i) => `m_${String(i).padStart(24, "0")}.png`).join(",") }).ok).toBe(false);
    expect(mediaIds(`${PHOTO},nope`)).toEqual([PHOTO]);
    expect(joinMediaIds([])).toBeNull();
  });

  it("are never in a model's tool schema", () => {
    expect(Object.keys(recordSchema(entries).properties)).not.toContain("photos");
  });

  it("know an image by its bytes", () => {
    expect(imageTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageTypeOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(imageTypeOf(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });
});

describe("journal building blocks in the validator", () => {
  it("keeps rich text and media out of forms and model tools", () => {
    const manifest = clone(diaryExtension) as ExtensionManifest;
    manifest.views = [...manifest.views.slice(0, 4), { id: "form", label: { en: "Form" }, blocks: [{ type: "form", label: { en: "Write" }, collection: "entries", fields: ["date", "body"] }] }];
    manifest.tools.push({ kind: "insert", name: "add", description: "Add", collection: "entries", fields: ["date", "photos"] });
    expect(problems(manifest)).toEqual(expect.arrayContaining([
      "view form block 0 cannot edit rich text or media; use a composer block",
      "tool add cannot write photos: only the composer writes rich text and media",
    ]));
  });

  it("needs the media permission to keep photos", () => {
    const manifest = clone(diaryExtension);
    manifest.permissions = manifest.permissions.filter((p) => p !== "media");
    expect(problems(manifest)).toContain("view today block 2 needs the media permission to keep photos");
  });

  it("checks a calendar layer's fields", () => {
    const manifest = clone(diaryExtension);
    manifest.calendarLayer!.fields = { ...manifest.calendarLayer!.fields, text: "template" };
    expect(problems(manifest)).toContain("calendarLayer text must be a richtext field");
  });

  it("needs an icon for every mood", () => {
    const manifest = clone(diaryExtension);
    delete manifest.collections[0].fields.find((f) => f.name === "mood")!.optionIcons!.bad;
    expect(problems(manifest)).toContain("view month block 0 mark must be an enum field with an icon for every option");
  });

  it("checks templates", () => {
    const manifest = clone(diaryExtension) as ExtensionManifest;
    manifest.templates!.push({ id: "plain", label: { en: "Again" }, paper: "glitter" as never, font: "sans", accent: "ink" });
    expect(problems(manifest)).toContain("template plain has an invalid or repeated id");
  });
});

describe("look-backs", () => {
  it("finds the same day a month, six months and years ago", () => {
    expect(lookBack("2026-12-10", "2026-11-10")).toBe("1m");
    expect(lookBack("2026-12-10", "2026-06-10")).toBe("6m");
    expect(lookBack("2026-12-10", "2024-12-10")).toBe("2y");
    expect(lookBack("2026-12-10", "2026-12-10")).toBeUndefined();
    expect(lookBack("2026-12-10", "2026-11-11")).toBeUndefined();
    expect(monthsBefore("2026-03-31", 1)).toBeUndefined();
    expect(monthsBefore("2026-01-15", 1)).toBe("2025-12-15");
    expect(monthsBefore("2026-03-15", 6)).toBe("2025-09-15");
  });
});
