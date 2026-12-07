import { describe, expect, it } from "vitest";
import { parseTodayFocus, parseTodayScope, type TodaySource } from "./today-context";
const id = "10000000-0000-4000-8000-000000000001";
const sources: TodaySource[] = [{ key: "work", kind: "project", id }, { key: "mail", kind: "email", id }];
describe("Today source scope", () => {
  it("keeps IDs only and discards caller-authored source text and identity", () => {
    expect(parseTodayScope({ day: "2026-11-07", sources: [{ ...sources[0], title: "forged", body: "private" }], userId: "other", selectedKey: "work" })).toEqual({ day: "2026-11-07", sources: [sources[0]], selectedKey: "work" });
  });
  it("rejects unknown, duplicate, oversized or invalid references", () => {
    for (const value of [{ day: "today", sources }, { day: "2026-11-07", sources: [sources[0], sources[0]] }, { day: "2026-11-07", sources, selectedKey: "foreign" }, { day: "2026-11-07", sources: [{ ...sources[0], id: "foreign" }] }]) expect(() => parseTodayScope(value)).toThrow();
  });
  it("accepts the model's contextual choice without applying deadline scores", () => {
    expect(parseTodayFocus({ work: [{ key: "work", reason: "The collaborator is waiting for the revised results." }], mail: [] }, sources)).toEqual({ work: [{ key: "work", reason: "The collaborator is waiting for the revised results." }], mail: [] });
    expect(parseTodayFocus({ work: [], mail: [] }, sources)).toEqual({ work: [], mail: [] });
  });
  it("rejects fabricated, duplicate, cross-card references and empty reasoning", () => {
    for (const value of [{ work: [{ key: "foreign", reason: "x" }], mail: [] }, { work: [{ key: "mail", reason: "x" }], mail: [] }, { work: [{ key: "work", reason: "" }], mail: [] }, { work: [], mail: [{ key: "mail", reason: "x" }, { key: "mail", reason: "y" }] }]) expect(parseTodayFocus(value, sources)).toBeNull();
  });
});
