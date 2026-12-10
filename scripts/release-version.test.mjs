// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compareReleaseVersions, parseArgs, prepareRelease } from "./release-version.mjs";

const entry = (version, date) => ({
  version,
  date,
  title: { en: `Albarque ${version}`, "zh-CN": "", ja: "" },
  highlights: [{ kind: "feature", text: { en: "Something new.", "zh-CN": "", ja: "" } }]
});

const input = (version, { current = "0.1.5", ledger = [entry("0.1.6", null), entry("0.1.5", "2026-12-09")] } = {}) => ({
  version,
  date: "2026-12-10",
  packageJson: { name: "albarque", version: current },
  packageLock: { name: "albarque", version: current, packages: { "": { version: current } } },
  ledger: { releases: ledger }
});

describe("release-version", () => {
  it("orders versions, a beta before its plain version", () => {
    expect(compareReleaseVersions("0.1.6", "0.1.5")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.2.0-beta.2", "0.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.2.0-beta.9", "0.2.0")).toBeLessThan(0);
    expect(compareReleaseVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.1.6", "0.1.6")).toBe(0);
  });

  it("sets the version and dates the notes for a stable release", () => {
    const data = input("0.1.6");
    const result = prepareRelease(data);
    expect(result.channel).toBe("stable");
    expect(result.changed).toEqual(["package.json", "package-lock.json", "src/lib/release-notes/ledger.json"]);
    expect([data.packageJson.version, data.packageLock.version, data.packageLock.packages[""].version]).toEqual(["0.1.6", "0.1.6", "0.1.6"]);
    expect(data.ledger.releases.map(release => release.date)).toEqual(["2026-12-10", "2026-12-09"]);
    expect(result.notes).toContain("- **New:** Something new.");
  });

  it("leaves a preview's notes undated", () => {
    const data = input("0.1.6-beta.1");
    const result = prepareRelease(data);
    expect(result.channel).toBe("preview");
    expect(result.changed).toEqual(["package.json", "package-lock.json"]);
    expect(data.ledger.releases[0].date).toBeNull();
    expect(result.notes).toContain("A preview of Albarque 0.1.6");
  });

  it("accepts a version that is already bumped and dated", () => {
    const data = input("0.1.6", { current: "0.1.6", ledger: [entry("0.1.6", "2026-12-09")] });
    expect(prepareRelease(data).changed).toEqual([]);
    expect(data.ledger.releases[0].date).toBe("2026-12-09");
  });

  it("refuses a release without notes, an older version, or a preview of a released version", () => {
    expect(() => prepareRelease(input("0.1.7"))).toThrow(/0\.1\.7 are missing/);
    expect(() => prepareRelease(input("0.1.5", { ledger: [entry("0.1.6", null), entry("0.1.5", null)] }))).toThrow(/not the newest/);
    expect(() => prepareRelease(input("0.1.4"))).toThrow(/older than 0\.1\.5/);
    expect(() => prepareRelease(input("0.1.5-beta.1", { ledger: [entry("0.1.5", "2026-12-09")] }))).toThrow(/older than|already released/);
    expect(() => prepareRelease(input("0.1.6", { ledger: [{ ...entry("0.1.6", null), highlights: [] }] }))).toThrow(/no highlights/);
    expect(() => prepareRelease(input("v0.1.6"))).toThrow(/Use a version/);
    expect(() => prepareRelease(input("0.1.6-dev.3"))).toThrow(/Use a version/);
  });

  it("reads its arguments", () => {
    expect(parseArgs(["0.1.6", "--date", "2026-12-10", "--notes", "notes.md"])).toEqual({ version: "0.1.6", date: "2026-12-10", notes: "notes.md" });
    expect(() => parseArgs([])).toThrow(/Usage/);
    expect(() => parseArgs(["0.1.6", "--date"])).toThrow(/needs a value/);
    expect(() => parseArgs(["0.1.6", "--channel", "x"])).toThrow(/Unknown option/);
  });
});
