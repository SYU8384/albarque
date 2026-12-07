import { describe, expect, it } from "vitest";
import { diffLines, foldUnchanged } from "./line-diff";

describe("diffLines", () => {
  it("marks changed, added and removed lines and keeps the rest", () => {
    expect(diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "same", text: "c" },
      { kind: "same", text: "d" },
      { kind: "added", text: "e" },
    ]);
  });

  it("handles empty text on either side and identical text", () => {
    expect(diffLines("", "new")).toEqual([{ kind: "removed", text: "" }, { kind: "added", text: "new" }]);
    expect(diffLines("same\ntext", "same\ntext").every((line) => line.kind === "same")).toBe(true);
  });

  it("finds a moved block as a removal and an addition, keeping the common lines", () => {
    const result = diffLines("x\ny\nz", "y\nz\nx");
    expect(result.filter((line) => line.kind === "same").map((line) => line.text)).toEqual(["y", "z"]);
    expect(result.filter((line) => line.kind !== "same")).toEqual([{ kind: "removed", text: "x" }, { kind: "added", text: "x" }]);
  });

  it("falls back to whole replacement for very large bodies", () => {
    const before = Array.from({ length: 3000 }, (_, index) => `old ${index}`).join("\n");
    const after = Array.from({ length: 3000 }, (_, index) => `new ${index}`).join("\n");
    const result = diffLines(before, after);
    expect(result).toHaveLength(6000);
    expect(result[0]).toEqual({ kind: "removed", text: "old 0" });
    expect(result[3000]).toEqual({ kind: "added", text: "new 0" });
  });
});

describe("foldUnchanged", () => {
  it("keeps two lines of context around a change and folds the rest", () => {
    const lines = diffLines(["1", "2", "3", "4", "5", "6", "7", "8"].join("\n"), ["1", "2", "3", "4", "five", "6", "7", "8"].join("\n"));
    expect(foldUnchanged(lines)).toEqual([
      { kind: "skipped", count: 2 },
      { kind: "same", text: "3" },
      { kind: "same", text: "4" },
      { kind: "removed", text: "5" },
      { kind: "added", text: "five" },
      { kind: "same", text: "6" },
      { kind: "same", text: "7" },
      { kind: "skipped", count: 1 },
    ]);
  });
});
