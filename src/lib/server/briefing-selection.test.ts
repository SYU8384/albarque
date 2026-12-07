import { describe, it, expect, vi } from "vitest";
import { defaultEmailBriefingSettings, normalizeEmailBriefingSettings, routineNeedsScopeConfirmation } from "@/lib/manager-routines";
import { interpretBriefingSelection, validateBriefingSelection } from "./briefing-selection";
const labels = [{ id: "hollin-id", name: "Hollin", status: "active" as const }];
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: async () => ({ data: labels }) }) }) }) }));
describe("confirmed briefing selection", () => {
  it("resolves category instructions to a stable id and requires owner confirmation", () => {
    const selection = interpretBriefingSelection("Brief me on email from the Hollin category.", defaultEmailBriefingSettings, labels);
    expect(selection.categoryIds).toEqual(["hollin-id"]);
    expect(selection.confirmed).toBe(false);
    expect(normalizeEmailBriefingSettings({ ...defaultEmailBriefingSettings, selection }).selection).toEqual(selection);
  });
  it.each([{ supplied: [] }, { supplied: [{ ...labels[0], status: "archived" as const }] }, { supplied: [...labels, { ...labels[0], id: "duplicate" }] }])("rejects absent, archived or ambiguous categories", ({ supplied }) => {
    expect(() => interpretBriefingSelection("Brief me on email from the Hollin category.", defaultEmailBriefingSettings, supplied)).toThrow(/missing or ambiguous/);
  });
  it.each(["Brief me on email from an Unknown category.", "Only email from professor@example.com", "Summarize the category emails."])("never widens unresolved restrictions: %s", instruction => {
    expect(() => interpretBriefingSelection(instruction, defaultEmailBriefingSettings, labels)).toThrow();
  });
  it("supports explicit all-mail instructions and Chinese category instructions", () => {
    expect(interpretBriefingSelection("Summarize what's actionable since the last briefing.", defaultEmailBriefingSettings, labels).categoryIds).toEqual([]);
    expect(interpretBriefingSelection("汇总来自 Hollin 分类的邮件。", defaultEmailBriefingSettings, labels).categoryIds).toEqual(["hollin-id"]);
  });
  it("validates confirmation and rejects changed text, settings and forged category IDs", async () => {
    const description = "Brief me on email from the Hollin category.";
    const selection = { ...interpretBriefingSelection(description, defaultEmailBriefingSettings, labels), confirmed: true };
    const settings = { ...defaultEmailBriefingSettings, selection };
    await expect(validateBriefingSelection("owner", description, settings)).resolves.toMatchObject({ confirmed: true });
    expect(routineNeedsScopeConfirmation({ description, settings })).toBe(false);
    expect(routineNeedsScopeConfirmation({ description: description + " Be concise.", settings })).toBe(true);
    await expect(validateBriefingSelection("owner", description, { ...settings, detail: "detailed" })).rejects.toThrow(/Confirm/);
    await expect(validateBriefingSelection("owner", description, { ...settings, selection: { ...selection, categoryIds: [] } })).rejects.toThrow(/Confirm/);
  });
});
