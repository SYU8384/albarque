import { describe, expect, it } from "vitest";
import { lastingRelationshipContext, relationshipContextProblem } from "./relationship-context";

describe("relationship context guard", () => {
  it.each([
    "Thesis advisor; prefers short emails in Japanese.",
    "Emi Kurata cohosts the Tuesday seminar with Prof. Prescott.",
    "Matsuda-sensei (k@example.com, City University affiliation) approved serving as sub-advisor for fall 2026.",
    "指導教員。メールは日本語を好む。",
    "共同研究者，负责每周的研讨会。"
  ])("keeps lasting background, roles and preferences: %s", value => {
    expect(lastingRelationshipContext(value)).toBe(value);
  });

  it.each([
    ["石田先生が契約変更後に開始する方針に同意", "one_off_event"],
    ["Clara confirmed attendance on October 8.", "dated_event"],
    ["Agreed to start once the contract is amended.", "one_off_event"],
    ["Replied yesterday about the RA allocation.", "dated_event"],
    ["Meeting moved to 2026-11-25.", "dated_event"],
    ["11月25日に打ち合わせ", "dated_event"],
    ["Will send the revised draft next week.", "dated_event"],
    ["他答应了下周开始。", "dated_event"],
    ["研究会に招待しました。", "one_off_event"]
  ])("rejects one-off or dated developments: %s", (value, problem) => {
    expect(relationshipContextProblem(value)).toBe(problem);
    expect(lastingRelationshipContext(value)).toBeUndefined();
  });

  it("rejects text that only repeats the email's own summary", () => {
    const summary = "Discussed the RA budget for the lab.";
    expect(relationshipContextProblem(" discussed the RA budget for the lab ", [summary])).toBe("email_summary");
    expect(lastingRelationshipContext("Lab manager for the RA budget.", [summary])).toBe("Lab manager for the RA budget.");
  });

  it("returns nothing for empty or non-string values", () => {
    expect(lastingRelationshipContext("   ")).toBeUndefined();
    expect(lastingRelationshipContext(undefined)).toBeUndefined();
    expect(lastingRelationshipContext(42)).toBeUndefined();
  });
});
