import { describe, expect, it } from "vitest";
import { DEFAULT_CALENDAR_COLOR_RULES, calendarCategoryForTitle, calendarKeywordMatches, reviewCalendarColorScheme } from "./calendar-color-scheme";
const rules = () => structuredClone(DEFAULT_CALENDAR_COLOR_RULES);
describe("calendar color schemes", () => {
  it("preserves all eight requested defaults and Google IDs", () => {
    expect(rules().map((rule) => rule.colorId)).toEqual(["9", "10", "5", "11", "3", "6", "8", "4"]);
    expect(calendarCategoryForTitle("Dentist appointment", rules())?.id).toBe("health");
    expect(calendarCategoryForTitle("Classes begin", rules())?.id).toBe("study");
    expect(calendarCategoryForTitle("Hakone trip", rules())?.id).toBe("travel");
    expect(calendarCategoryForTitle("Uncategorized event", rules())).toBeUndefined();
  });
  it("matches whole words, plurals, CJK and literal punctuation without regex injection", () => {
    expect(calendarKeywordMatches("update", "date")).toBe(false);
    expect(calendarKeywordMatches("classical music", "class")).toBe(false);
    expect(calendarKeywordMatches("Team meetings", "meeting")).toBe(true);
    expect(calendarKeywordMatches("歯医者の予約", "歯医者")).toBe(true);
    expect(calendarKeywordMatches("C++ lesson", "C++")).toBe(true);
    expect(calendarKeywordMatches("anything", ".*")).toBe(false);
  });
  it("proposes shared keyword removal without mutating the draft", () => {
    const draft = rules(); draft[2].keywords.push(" COFFEE ");
    const review = reviewCalendarColorScheme(draft);
    expect(review.conflicts).toHaveLength(1);
    expect(review.changes[0]).toContain("remove it from Family");
    expect(review.rules[2].keywords).toEqual(["family"]);
    expect(draft[2].keywords).toContain(" COFFEE ");
    expect(reviewCalendarColorScheme(review.rules).changes).toEqual([]);
  });
  it("detects overlap and uses urgency then specificity then order", () => {
    const draft = rules(); draft[2].keywords.push("project review");
    const review = reviewCalendarColorScheme(draft, ["Project review", "Urgent project review", "Lunch meeting"]);
    expect(review.conflicts.length).toBeGreaterThan(0);
    expect(review.ambiguous.map((event) => event.winner)).toEqual([draft[2].name, draft[7].name, draft[0].name]);
  });
  it("blocks duplicate names, malformed categories, invalid colors and oversized rules", () => {
    const draft = rules(); draft[1].name = " FAMILY ";
    expect(() => reviewCalendarColorScheme(draft)).toThrow("different");
    expect(() => reviewCalendarColorScheme(null)).toThrow();
    const bad = rules(); bad[0].colorId = "999"; expect(() => reviewCalendarColorScheme(bad)).toThrow("supported");
    const duplicate = rules(); duplicate[1].id = "work"; expect(() => reviewCalendarColorScheme(duplicate)).toThrow("ID");
    const large = rules(); large[0].keywords = Array(51).fill("work"); expect(() => reviewCalendarColorScheme(large)).toThrow("50");
  });
  it("warns about shared colors but allows a confirmed intentional choice", () => {
    const draft = rules(); draft[1].colorId = "9";
    const review = reviewCalendarColorScheme(draft);
    expect(review.conflicts[0]).toContain("same color");
    expect(review.rules[1].colorId).toBe("9");
  });
});