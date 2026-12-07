import { describe, expect, it } from "vitest";
import { CSV_EXPORT_MAX_ROWS, escapeCsvCell, serializeCsv } from "./csv-export";

describe("csv-export", () => {
  it("escapes RFC 4180 special characters and handles nullish values", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(42)).toBe("42");
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell("a,b")).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
  });

  it("neutralizes spreadsheet formula injection prefixes", () => {
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(escapeCsvCell("-1+1")).toBe("'-1+1");
    expect(escapeCsvCell("@evil,cell")).toBe("\"'@evil,cell\"");
    expect(escapeCsvCell("\t=1")).toBe("'\t=1");
    expect(escapeCsvCell("\r=1")).toBe("\"'\\r=1\"".replace("\\r", "\r"));
  });

  it("serializes headers and rows with CRLF line endings", () => {
    const out = serializeCsv(["user_id", "usd_spent", "note"], [
      ["u1", "0.001500000", "ok"],
      ["u2", "0.000000000", "=1+1"]
    ]);
    expect(out).toBe("user_id,usd_spent,note\r\nu1,0.001500000,ok\r\nu2,0.000000000,'=1+1");
    expect(CSV_EXPORT_MAX_ROWS).toBe(50_000);
  });
});
