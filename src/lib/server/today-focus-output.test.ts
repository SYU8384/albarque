// @vitest-environment node
import { expect, it } from "vitest";
import { todayFocusContract } from "./today-focus-output";
const contract = todayFocusContract({ now: "2026-11-08T12:00:00Z", day: "2026-11-08", timeZone: "Asia/Tokyo", schedule: [], incomplete: false, sources: [
  { key: "project:canonical:handoff", kind: "project", id: "private-record-id", title: "Paper", evidence: {} },
  { key: "email:delivery:canonical", kind: "email", id: "private-mail-id", title: "Request", evidence: {} },
] });
it("exposes short aliases and restores grouped presentation identity", () => {
  expect(contract.context.sources.map(source => source.key)).toEqual(["s0", "s1"]);
  expect(contract.context.sources[0]).not.toHaveProperty("id");
  expect(contract.parse(JSON.stringify({ work: [{ key: "s0", reason: "Review" }], mail: [{ key: "s1", reason: "Reply" }] })).value).toEqual({ work: [{ key: "project:canonical:handoff", reason: "Review" }], mail: [{ key: "email:delivery:canonical", reason: "Reply" }] });
});
it.each([
  ["invalid_json", "not json"],
  ["unknown_reference", JSON.stringify({ work: [{ key: "foreign", reason: "x" }], mail: [] })],
  ["wrong_section", JSON.stringify({ work: [{ key: "s1", reason: "x" }], mail: [] })],
  ["duplicate_reference", JSON.stringify({ work: [], mail: [{ key: "s1", reason: "x" }, { key: "s1", reason: "y" }] })],
  ["invalid_reason", JSON.stringify({ work: [{ key: "s0", reason: " " }], mail: [] })],
  ["invalid_shape", JSON.stringify({ work: [] })],
])("categorizes %s without retaining source or provider text", (failure, text) => {
  expect(contract.parse(text)).toEqual({ value: null, failure });
});
it("rejects truncated output even when its JSON is syntactically valid", () => {
  expect(contract.parse('{"work":[],"mail":[]}', "truncated")).toEqual({ value: null, failure: "truncated" });
});
it("accepts an empty selection without inventing priorities", () => {
  expect(contract.parse('{"work":[],"mail":[]}').value).toEqual({ work: [], mail: [] });
});
