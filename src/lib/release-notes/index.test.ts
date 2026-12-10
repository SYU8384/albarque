import { describe, expect, it } from "vitest";
import packageJson from "../../../package.json";
import {
  RELEASE_NOTES,
  RELEASE_NOTE_KINDS,
  RELEASE_NOTE_LOCALES,
  localizeReleaseText,
  parseVersion,
  releaseChannelOf,
  releaseNotesKey,
  visibleReleaseNotes,
  type ReleaseNote
} from ".";

const text = (en: string) => ({ en, "zh-CN": `${en} (zh)`, ja: `${en} (ja)` });
const note = (version: string, date: string | null, highlights = 1): ReleaseNote => ({
  version,
  date,
  title: text(`Albarque ${version}`),
  highlights: Array.from({ length: highlights }, (_, i) => ({ kind: "feature" as const, text: text(`Line ${i}`) }))
});
const ledger = [note("0.2.0", null, 2), note("0.1.5", "2026-12-10"), note("0.1.4", "2026-12-09")];

describe("release notes ledger", () => {
  it("lists plain versions, newest first, each once", () => {
    const versions = RELEASE_NOTES.map(entry => entry.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const version of versions) expect(parseVersion(version)?.pre).toBeNull();
    const sorted = [...versions].sort((a, b) => {
      const x = parseVersion(a)!.core, y = parseVersion(b)!.core;
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    });
    expect(versions).toEqual(sorted);
  });

  it("has a title and highlights in every language, with known kinds and real dates", () => {
    for (const entry of RELEASE_NOTES) {
      expect(entry.date === null || /^\d{4}-\d{2}-\d{2}$/.test(entry.date), entry.version).toBe(true);
      expect(entry.highlights.length, entry.version).toBeGreaterThan(0);
      for (const copy of [entry.title, ...entry.highlights.map(item => item.text)]) {
        for (const locale of RELEASE_NOTE_LOCALES) expect(copy[locale]?.trim(), `${entry.version} ${locale}`).toBeTruthy();
      }
      for (const item of entry.highlights) expect(RELEASE_NOTE_KINDS).toContain(item.kind);
    }
  });

  it("leaves only the newest version undated", () => {
    RELEASE_NOTES.slice(1).forEach(entry => expect(entry.date, entry.version).not.toBeNull());
  });

  it("has notes for the version in package.json, so no release ships without them", () => {
    const current = parseVersion(packageJson.version)!.core.join(".");
    expect(RELEASE_NOTES.map(entry => entry.version)).toContain(current);
  });
});

describe("visibleReleaseNotes", () => {
  it("shows a stable copy every version up to its own", () => {
    expect(visibleReleaseNotes("0.1.5", ledger).map(entry => [entry.version, entry.upcoming])).toEqual([["0.1.5", null], ["0.1.4", null]]);
    expect(visibleReleaseNotes("0.1.4", ledger).map(entry => entry.version)).toEqual(["0.1.4"]);
  });

  it("shows previews and dev builds the version they lead to as upcoming", () => {
    expect(visibleReleaseNotes("0.2.0-beta.1", ledger).map(entry => [entry.version, entry.upcoming])).toEqual([["0.2.0", "preview"], ["0.1.5", null], ["0.1.4", null]]);
    expect(visibleReleaseNotes("0.2.0-dev.42", ledger)[0]).toMatchObject({ version: "0.2.0", upcoming: "dev" });
    expect(visibleReleaseNotes("0.1.6-dev.3", ledger).map(entry => entry.version)).toEqual(["0.1.5", "0.1.4"]);
    expect(visibleReleaseNotes("0.2.0-test.7", ledger)[0].upcoming).toBe("dev");
  });

  it("shows only released notes when the version is unknown", () => {
    expect(visibleReleaseNotes("", ledger).map(entry => entry.version)).toEqual(["0.1.5", "0.1.4"]);
  });
});

describe("release note helpers", () => {
  it("names channels as the desktop updater does", () => {
    expect(releaseChannelOf("0.2.0")).toBe("stable");
    expect(releaseChannelOf("0.2.0-beta.2")).toBe("preview");
    expect(releaseChannelOf("0.2.1-dev.42")).toBe("dev");
  });

  it("changes the seen key when the newest note gains a highlight", () => {
    const before = releaseNotesKey(visibleReleaseNotes("0.2.0-dev.1", ledger));
    const after = releaseNotesKey(visibleReleaseNotes("0.2.0-dev.2", [note("0.2.0", null, 3), ...ledger.slice(1)]));
    expect(before).toBe("0.2.0:2");
    expect(after).toBe("0.2.0:3");
    expect(releaseNotesKey([])).toBeNull();
  });

  it("falls back to English", () => {
    expect(localizeReleaseText(text("Hi"), "ja")).toBe("Hi (ja)");
    expect(localizeReleaseText(text("Hi"), "fr")).toBe("Hi");
  });
});
