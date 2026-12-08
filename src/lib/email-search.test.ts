import { describe, expect, it } from "vitest";
import { decodeEmailSearch, encodeEmailSearch, localDateBoundary, localDateValue, normalizeEmailSearchSpec } from "./email-search";
import { inboxCountScopeKey, inboxQueryKey, normalizeInboxQuery, serializeInboxQuery } from "./inbox-query";
describe("email search", () => {
  it("displays saved end instants correctly when they fall inside a local day", () => {
    expect(localDateValue(new Date(2026, 10, 30, 12).toISOString(), true)).toBe("2026-11-30");
    expect(localDateValue(new Date(2026, 11, 1, 0).toISOString(), true)).toBe("2026-11-30");
  });
  it("round trips Unicode and literal punctuation without losing conditions", () => {
    const spec = { text: "合同 100%_ (客户)", from: "alice@example.com", subject: "报价", filename: "财务.pdf", hasAttachment: true, fileType: "pdf" as const, after: "2026-11-01T00:00:00+09:00", before: "2026-12-01T00:00:00+09:00" };
    expect(decodeEmailSearch(encodeEmailSearch(spec))?.spec).toEqual({ ...spec, after: "2026-10-31T15:00:00.000Z", before: "2026-11-30T15:00:00.000Z" });
  });
  it.each(["om-search-v1:bad!", "om-search-v2:abc", "om-search-v1:" + btoa('{"text":"ok","unknown":true}'), "x".repeat(4097)])("rejects invalid queries without broadening the search: %s", input => expect(decodeEmailSearch(input)).toBeNull());
  it("rejects invalid dates, ranges, type and boolean values", () => {
    expect(normalizeEmailSearchSpec({ text: "", after: "yesterday" })).toBeNull();
    expect(normalizeEmailSearchSpec({ text: "", after: "2026-02-31T00:00:00Z" })).toBeNull();
    expect(normalizeEmailSearchSpec({ text: "", after: "2026-11-02T00:00:00Z", before: "2026-11-01T00:00:00Z" })).toBeNull();
    expect(normalizeEmailSearchSpec({ text: "", fileType: "executable" })).toBeNull();
    expect(normalizeEmailSearchSpec({ text: "", hasAttachment: "false" })).toBeNull();
    expect(localDateBoundary("2026-02-31")).toBeUndefined();
  });
  it("retains the complete query in URLs, caches and bulk selection normalization", () => {
    const q = encodeEmailSearch({ text: "contracts", from: "alice", fileType: "pdf" });
    const first = normalizeInboxQuery({ q, unread: true, category: ["clients"], workflows: ["important"] })!;
    expect(serializeInboxQuery(first).get("q")).toBe(q);
    expect(normalizeInboxQuery(JSON.parse(JSON.stringify(first)))).toEqual(first);
    const other = { ...first, q: encodeEmailSearch({ text: "contracts", from: "bob", fileType: "pdf" }) };
    expect(inboxQueryKey(first)).not.toBe(inboxQueryKey(other));
    expect(inboxCountScopeKey("owner", first)).not.toBe(inboxCountScopeKey("owner", other));
    expect(normalizeInboxQuery({ q: "om-search-v2:bad" })).toBeNull();
  });
});

describe("folder condition", () => {
  it("keeps a folder id through encoding, lowercased", () => {
    const q = encodeEmailSearch({ text: "", folder: "00000000-0000-4000-8000-0000000000AB" });
    expect(decodeEmailSearch(q)).toEqual({ structured: true, spec: { text: "", folder: "00000000-0000-4000-8000-0000000000ab" } });
  });

  it("rejects anything that is not a folder id", () => {
    expect(normalizeEmailSearchSpec({ text: "", folder: "Projects" })).toBeNull();
    expect(normalizeEmailSearchSpec({ text: "", folder: 42 })).toBeNull();
  });
});
