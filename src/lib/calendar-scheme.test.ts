import { describe, expect, it } from "vitest";
import { DEFAULT_CALENDAR_COLOR_RULES } from "./calendar-color-scheme";
import {
  applyCalendarSchemePreset, calendarSchemeFromLegacy, calendarSchemePreset, mergeCalendarCategories, removeCalendarCategory,
  resolveCalendarSchemeEvent, reviewCalendarScheme, splitCalendarCategory, validateCalendarScheme, type CalendarCategory
} from "./calendar-scheme";
const custom = (id = "research"): CalendarCategory => ({ id, name: "Research", keywords: ["research"], colorId: "3", enabled: true, parentId: null });
describe("flexible whole-life schemes", () => {
  it("both presets cover every life area and return independent editable copies", () => {
    const simple = calendarSchemePreset("simple"), detailed = calendarSchemePreset("detailed");
    for (const id of ["work-study", "family", "social", "health", "travel", "admin", "personal"]) {
      expect(simple.categories.some((item) => item.id === id)).toBe(true);
      expect(detailed.categories.some((item) => item.id === id)).toBe(true);
    }
    expect(detailed.categories.filter((item) => item.parentId === "work-study").map((item) => item.id)).toEqual(["work", "study"]);
    simple.categories[0].keywords.push("changed");
    expect(calendarSchemePreset("simple").categories[0].keywords).not.toContain("changed");
  });
  it("uses category, manual and source colors even with old urgency metadata", () => {
    const scheme = calendarSchemePreset("simple"), event = { id: "1", title: "Urgent dentist appointment", sourceColor: "#616161" };
    scheme.urgency = { enabled: true, name: "My priority", keywords: ["urgent"], colorOverride: true, colorId: "4" };
    const saved = validateCalendarScheme(scheme);
    expect(resolveCalendarSchemeEvent(event, saved)).toMatchObject({ category: { id: "health" }, displayColor: "#d50000", explanation: "Health & care (“appointment”)" });
    expect(resolveCalendarSchemeEvent({ ...event, explicitColorId: "2" }, saved).displayColor).toBe("#33b679");
    saved.mode = "existing";
    expect(resolveCalendarSchemeEvent(event, saved).displayColor).toBe("#616161");
  });
  it("preserves legacy category settings and compatibility metadata without mutating them", () => {
    const rules = structuredClone(DEFAULT_CALENDAR_COLOR_RULES);
    rules[0].name = "My job"; rules[7].name = "My priority"; rules[7].keywords = ["important", "緊急"];
    const converted = calendarSchemeFromLegacy(rules);
    expect(converted.categories[0]).toMatchObject({ name: "My job", colorId: "9", keywords: rules[0].keywords });
    expect(converted.urgency).toMatchObject({ name: "My priority", keywords: ["important", "緊急"], colorOverride: true, colorId: "4" });
    expect(resolveCalendarSchemeEvent({ id: "1", title: "important doctor" }, converted).displayColor).toBe("#d50000");
    converted.categories[0].keywords.push("new");
    expect(rules[0].keywords).not.toContain("new");
  });
  it("splits any root, gives child precedence, and retains parent fallback", () => {
    let scheme = splitCalendarCategory(calendarSchemePreset("simple"), "work-study", custom());
    expect(resolveCalendarSchemeEvent({ id: "1", title: "Research project meeting" }, scheme).category?.id).toBe("research");
    expect(resolveCalendarSchemeEvent({ id: "2", title: "Office meeting" }, scheme).category?.id).toBe("work-study");
    scheme.categories.find((item) => item.id === "research")!.enabled = false;
    expect(resolveCalendarSchemeEvent({ id: "1", title: "Research meeting" }, scheme).category?.id).toBe("work-study");
    scheme.categories.find((item) => item.id === "work-study")!.enabled = false;
    expect(resolveCalendarSchemeEvent({ id: "1", title: "Research meeting" }, scheme).category).toBeUndefined();
  });
  it("merges selected roots with children and keywords while leaving the source intact", () => {
    const original = calendarSchemePreset("detailed");
    const merged = mergeCalendarCategories(original, ["work-study", "admin"], { ...custom("obligations"), name: "Obligations", colorId: "9" });
    expect(merged.categories[0].id).toBe("obligations");
    expect(merged.categories[0].keywords).toContain("office"); expect(merged.categories[0].keywords).toContain("visa");
    expect(merged.categories.some((item) => item.parentId === "work-study")).toBe(false);
    expect(original.categories).toHaveLength(9);
  });
  it("removing a parent promotes its children without losing categories or source events", () => {
    const scheme = removeCalendarCategory(calendarSchemePreset("detailed"), "work-study");
    expect(scheme.categories.find((item) => item.id === "study")?.parentId).toBeNull();
    expect(scheme.categories.find((item) => item.id === "work")?.parentId).toBeNull();
  });
  it("presets can retain custom categories and settings or stage a fresh copy", () => {
    const scheme = calendarSchemePreset("simple"); scheme.categories[0].name = "My work"; scheme.categories.push(custom()); scheme.mode = "existing";
    const kept = applyCalendarSchemePreset(scheme, "detailed", true);
    expect(kept.categories.some((item) => item.id === "research")).toBe(true); expect(kept.categories[0].name).toBe("My work"); expect(kept.mode).toBe("existing");
    expect(applyCalendarSchemePreset(scheme, "simple", false).categories.some((item) => item.id === "research")).toBe(false);
    expect(scheme.categories[0].name).toBe("My work");
  });
  it("review proposes keyword ownership and permits user-chosen shared or exclusive rules", () => {
    const old = calendarSchemePreset("simple"), draft = structuredClone(old); draft.categories[1].keywords.push("coffee");
    const review = reviewCalendarScheme(draft, old, [{ id: "1", title: "Coffee", sourceColor: "#616161" }]);
    expect(review.conflicts.some((item) => item.keyword === "coffee")).toBe(true);
    expect(review.adjustments[0]).toContain("Social");
    expect(review.scheme.categories[2].keywords).not.toContain("coffee");
    const chosen = reviewCalendarScheme(draft, old, [], { coffee: "social" });
    expect(chosen.scheme.categories[1].keywords).not.toContain("coffee");
    const shared = reviewCalendarScheme(draft, old, [], { coffee: "shared" });
    expect(shared.scheme.categories[1].keywords).toContain("coffee"); expect(shared.scheme.categories[2].keywords).toContain("coffee");
    expect(resolveCalendarSchemeEvent({ id: "1", title: "Coffee" }, shared.scheme).category?.id).toBe("family");
    expect(draft.categories[2].keywords).toContain("coffee");
    expect(reviewCalendarScheme(shared.scheme, shared.scheme).scheme.categories[2].keywords).toContain("coffee");
  });
  it("checks all rules, reports overlap/colors and previews only 200 loaded events", () => {
    const old = calendarSchemePreset("simple"), draft = splitCalendarCategory(old, "work-study", { ...custom(), keywords: ["project meeting"] });
    const review = reviewCalendarScheme(draft, old, Array.from({ length: 205 }, (_, i) => ({ id: String(i), title: "Project meeting", sourceColor: "#616161" })));
    expect(review.truncated).toBe(true); expect(review.totalEvents).toBe(205); expect(review.events).toHaveLength(200);
    expect(review.events[0]).toMatchObject({ changed: true, newColor: "#8e24aa" });
    expect(review.conflicts.some((item) => item.kind === "overlap")).toBe(true);
    expect(review.changes.some((change) => change.includes("Research"))).toBe(true);
  });
  it("rejects duplicates, cycles, grandchild groups, invalid settings and keyword overflow", () => {
    const scheme = calendarSchemePreset("simple");
    scheme.categories[1].name = " WORK & STUDY "; expect(() => validateCalendarScheme(scheme)).toThrow("different");
    const cyclic = calendarSchemePreset("simple"); cyclic.categories[0].parentId = "family"; cyclic.categories[1].parentId = "work-study";
    expect(() => validateCalendarScheme(cyclic)).toThrow("cycles");
    const deep = calendarSchemePreset("detailed"); deep.categories.push({ ...custom(), parentId: "study" }); expect(() => validateCalendarScheme(deep)).toThrow("group");
    const tooMany = calendarSchemePreset("simple"); tooMany.categories = Array.from({ length: 33 }, (_, i) => ({ ...custom(String(i)), name: String(i) })); expect(() => validateCalendarScheme(tooMany)).toThrow("32");
    expect(() => validateCalendarScheme({ ...calendarSchemePreset("simple"), mode: ["keywords"] })).toThrow("mode");
    const invalid = calendarSchemePreset("simple"); invalid.categories[0].colorId = "99"; expect(() => validateCalendarScheme(invalid)).toThrow("color");
  });
  it("supports CJK phrases and literal punctuation, without matching keyword substrings", () => {
    const scheme = calendarSchemePreset("simple"); scheme.categories[3].keywords.push("歯医者", "医院");
    expect(resolveCalendarSchemeEvent({ id: "1", title: "歯医者の予約" }, scheme).category?.id).toBe("health");
    expect(resolveCalendarSchemeEvent({ id: "1", title: "Update" }, scheme).category).toBeUndefined();
  });
});
