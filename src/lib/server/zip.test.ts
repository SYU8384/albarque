import { describe, expect, it } from "vitest";
import { createStoredZip } from "./zip";

function entries(zip: Buffer) {
  const result: Array<{ name: string; body: string; flags: number }> = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26), size = zip.readUInt32LE(offset + 18);
    const start = offset + 30 + nameLength;
    result.push({ name: zip.subarray(offset + 30, start).toString("utf8"), body: zip.subarray(start, start + size).toString("utf8"), flags: zip.readUInt16LE(offset + 6) });
    offset = start + size;
  }
  return result;
}

describe("workspace ZIP names", () => {
  it("preserves multilingual names and marks their encoding", () => {
    const files = entries(createStoredZip([{ path: "notes/日本語.md", content: "one" }, { path: "notes/中文.md", content: "two" }]));
    expect(files.map(file => file.name)).toEqual(["notes/日本語.md", "notes/中文.md"]);
    expect(files.every(file => (file.flags & 0x800) !== 0)).toBe(true);
  });
  it("disambiguates sanitized, repeated and case-insensitive paths without losing contents", () => {
    const files = entries(createStoredZip(["a?.md", "a*.md", "A_.md", "a_ (2).md", "a?.md"].map((path, i) => ({ path: "../notes/" + path, content: String(i) }))));
    expect(new Set(files.map(file => file.name.toLowerCase())).size).toBe(5);
    expect(files.map(file => file.body)).toEqual(["0", "1", "2", "3", "4"]);
    expect(files.every(file => file.name.startsWith("notes/") && !file.name.includes(".."))).toBe(true);
  });
});
