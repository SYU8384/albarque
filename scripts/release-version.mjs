#!/usr/bin/env node
// @ts-check
/**
 * Prepares a stable or preview release in one step (docs/maintenance/releases.md):
 * sets the version in package.json and package-lock.json, dates the version's
 * entry in the release notes (stable only), and writes the English notes for
 * the GitHub release page. The release workflow runs it; it runs the same way
 * on a checkout.
 *
 *   node scripts/release-version.mjs 0.2.0 [--date 2026-12-10] [--notes release-notes.md]
 *
 * The notes must already be in src/lib/release-notes/ledger.json, added as
 * changes land: this never writes them, so no release goes out without them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

/** @param {string} version */
export function parseReleaseVersion(version) {
  const match = VERSION.exec(version);
  if (!match) return null;
  const [major, minor, patch, beta] = match.slice(1).map(part => (part === undefined ? undefined : Number(part)));
  return { core: [major, minor, patch].join("."), parts: /** @type {number[]} */ ([major, minor, patch]), beta };
}

/**
 * Orders two release versions; a beta comes before the plain version.
 * @param {string} a
 * @param {string} b
 */
export function compareReleaseVersions(a, b) {
  const left = parseReleaseVersion(a);
  const right = parseReleaseVersion(b);
  if (!left || !right) throw new Error(`Not a release version: ${left ? b : a}`);
  for (let index = 0; index < 3; index += 1) {
    if (left.parts[index] !== right.parts[index]) return left.parts[index] - right.parts[index];
  }
  if (left.beta === right.beta) return 0;
  return (left.beta ?? Infinity) - (right.beta ?? Infinity);
}

/**
 * @typedef {{ version: string, date: string | null, title: Record<string, string>, highlights: { kind: string, text: Record<string, string> }[] }} LedgerEntry
 * @param {{ version: string, date: string, packageJson: any, packageLock: any, ledger: { releases: LedgerEntry[] } }} input
 */
export function prepareRelease({ version, date, packageJson, packageLock, ledger }) {
  const target = parseReleaseVersion(version);
  if (!target) throw new Error(`Use a version such as 0.2.0 or 0.2.0-beta.1, not "${version}".`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Not a date: ${date}`);
  const current = packageJson.version;
  if (parseReleaseVersion(current) && compareReleaseVersions(version, current) < 0) {
    throw new Error(`${version} is older than ${current}, the version in package.json.`);
  }
  const channel = target.beta === undefined ? "stable" : "preview";
  const entry = ledger.releases[0];
  if (entry?.version !== target.core) {
    const where = ledger.releases.some(release => release.version === target.core) ? "are not the newest entry" : "are missing";
    throw new Error(`The release notes for ${target.core} ${where} in src/lib/release-notes/ledger.json. Add them at the top before releasing.`);
  }
  if (!entry.highlights.length) throw new Error(`The release notes for ${target.core} have no highlights yet.`);
  if (channel === "preview" && entry.date !== null) throw new Error(`${target.core} is already released, so a preview of it would be older.`);

  const changed = [];
  if (current !== version) {
    packageJson.version = version;
    packageLock.version = version;
    packageLock.packages[""].version = version;
    changed.push("package.json", "package-lock.json");
  }
  if (channel === "stable" && entry.date === null) {
    entry.date = date;
    changed.push("src/lib/release-notes/ledger.json");
  }
  return { channel, changed, notes: releasePageNotes(entry, channel) };
}

const KIND_LABELS = /** @type {Record<string, string>} */ ({ feature: "New", change: "Changed", fix: "Fixed", security: "Security" });

/**
 * The GitHub release page text: the English notes the app shows for this version.
 * @param {LedgerEntry} entry
 * @param {string} channel
 */
export function releasePageNotes(entry, channel) {
  const lines = [`## ${entry.title.en}`, ""];
  if (channel === "preview") lines.push(`A preview of Albarque ${entry.version}. Copies on the Preview update channel update to it.`, "");
  for (const highlight of entry.highlights) lines.push(`- **${KIND_LABELS[highlight.kind] ?? highlight.kind}:** ${highlight.text.en}`);
  lines.push("", "The same notes, in English, Chinese and Japanese, open in the app after it updates.");
  return `${lines.join("\n")}\n`;
}

/** @param {string[]} args */
export function parseArgs(args) {
  const [version, ...rest] = args;
  if (!version || version.startsWith("-")) throw new Error("Usage: release-version.mjs <version> [--date YYYY-MM-DD] [--notes file]");
  /** @type {{ version: string, date: string, notes?: string }} */
  const options = { version, date: new Date().toISOString().slice(0, 10) };
  for (let index = 0; index < rest.length; index += 2) {
    const value = rest[index + 1];
    if (value === undefined) throw new Error(`${rest[index]} needs a value.`);
    if (rest[index] === "--date") options.date = value;
    else if (rest[index] === "--notes") options.notes = value;
    else throw new Error(`Unknown option: ${rest[index]}`);
  }
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { version, date, notes } = parseArgs(process.argv.slice(2));
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files = { packageJson: "package.json", packageLock: "package-lock.json", ledger: "src/lib/release-notes/ledger.json" };
    const read = (/** @type {string} */ file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
    const data = { packageJson: read(files.packageJson), packageLock: read(files.packageLock), ledger: read(files.ledger) };
    const result = prepareRelease({ version, date, ...data });
    for (const [key, file] of Object.entries(files)) {
      if (result.changed.includes(file)) writeFileSync(path.join(root, file), `${JSON.stringify(data[/** @type {keyof typeof data} */ (key)], null, 2)}\n`);
    }
    if (notes) writeFileSync(notes, result.notes);
    console.log(`Albarque ${version} (${result.channel}): ${result.changed.length ? `updated ${result.changed.join(", ")}` : "already prepared"}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
