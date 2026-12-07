import { describe, expect, it } from "vitest";
import { calendarSchemePreset, resolveAlbarqueCalendarColor } from "./calendar-scheme";

describe("shared Albarque calendar event color", () => {
  it("matches the research meeting from the reported proposal", () => {
    expect(resolveAlbarqueCalendarColor({ id: "text-proposal", title: "Transit-equity research group Zoom meeting (Hale)" }, calendarSchemePreset("simple"))).toMatchObject({ colorId: "9", colorName: "Blueberry", category: { name: "Work & study" }, displayColor: "#3f51b5" });
  });
  it("uses manual colors ahead of matching categories with legacy urgency metadata", () => {
    const scheme = calendarSchemePreset("simple");
    scheme.urgency = { enabled: true, name: "Urgent", keywords: ["urgent"], colorOverride: true, colorId: "4" };
    expect(resolveAlbarqueCalendarColor({ id: "x", title: "Urgent research meeting", explicitColorId: "5" }, scheme)).toMatchObject({ colorId: "5", colorName: "Banana" });
    expect(resolveAlbarqueCalendarColor({ id: "x", title: "Urgent research meeting" }, scheme)).toMatchObject({ colorId: "9", colorName: "Blueberry" });
  });
  it("uses child categories, longer keywords and saved custom colors", () => {
    const scheme = calendarSchemePreset("detailed"); scheme.categories.find(c => c.id === "study")!.colorId = "22";
    expect(resolveAlbarqueCalendarColor({ id: "x", title: "Research meeting" }, scheme)).toMatchObject({ colorId: "22", category: { id: "study" }, colorName: "Amethyst" });
  });
  it("uses Basil as the uncategorized default without setting a manual override", () => {
    const event = { id: "x", title: "Xyz" };
    expect(resolveAlbarqueCalendarColor(event, calendarSchemePreset("simple"))).toMatchObject({ colorId: "10", colorName: "Basil", displayColor: "#0b8043", category: undefined });
    expect(event).not.toHaveProperty("explicitColorId");
  });
  it("honors existing-color mode and changes automatic colors with the saved scheme", () => {
    const scheme = calendarSchemePreset("simple"); const event = { id: "x", title: "Research" };
    scheme.mode = "existing";
    expect(resolveAlbarqueCalendarColor(event, scheme).colorId).toBe("10");
    scheme.mode = "keywords"; scheme.categories[0].colorId = "3";
    expect(resolveAlbarqueCalendarColor(event, scheme).colorId).toBe("3");
  });
  it("does not crash or mislabel an unsupported manual color", () => {
    expect(resolveAlbarqueCalendarColor({ id: "x", title: "Unknown xyz", explicitColorId: "invalid" }, calendarSchemePreset("simple"))).toMatchObject({ colorId: "10", colorName: "Basil" });
  });

});
