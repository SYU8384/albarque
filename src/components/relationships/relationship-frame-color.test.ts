import { describe, expect, it } from "vitest";
import { DEFAULT_FRAME_TOKENS, contactColorCss, entityTypeDefaultFrameToken, normalizeContactColor, relationshipColorTokenValue, resolveRelationshipFrameColor } from "./relationship-frame-color";
import type { WorkspaceContact } from "@/lib/types";

const baseContact = (overrides: Partial<WorkspaceContact>): WorkspaceContact => ({
  id: "rel-1",
  label: "Sample",
  kind: "partner",
  status: "active",
  notes: "",
  entityType: "person",
  updatedAt: "2026-08-30T00:00:00.000Z",
  ...overrides
});

describe("relationship-frame-color", () => {
  it("returns green for a person contact by default", () => {
    expect(entityTypeDefaultFrameToken("person")).toBe("green");
    expect(DEFAULT_FRAME_TOKENS.person).toBe("green");
  });

  it("returns blue for an organization contact by default", () => {
    expect(entityTypeDefaultFrameToken("organization")).toBe("blue");
    expect(DEFAULT_FRAME_TOKENS.organization).toBe("blue");
  });

  it("falls back to green when entityType is undefined", () => {
    expect(entityTypeDefaultFrameToken(undefined)).toBe("green");
  });

  it("normalizes 3, 6, and 8 digit hex strings", () => {
    expect(normalizeContactColor("#abc")).toBe("#abc");
    expect(normalizeContactColor("#aabbcc")).toBe("#aabbcc");
    expect(normalizeContactColor("#aabbccdd")).toBe("#aabbccdd");
    expect(normalizeContactColor("  #112233  ")).toBe("#112233");
  });

  it("rejects non-hex and token inputs as null overrides", () => {
    expect(normalizeContactColor("--green")).toBeNull();
    expect(normalizeContactColor("red")).toBeNull();
    expect(normalizeContactColor("")).toBeNull();
    expect(normalizeContactColor(null)).toBeNull();
    expect(normalizeContactColor(undefined)).toBeNull();
  });

  it("returns the green token when the contact has no override", () => {
    const result = resolveRelationshipFrameColor(baseContact({}));
    expect(result.cssColor).toBe("var(--green)");
    expect(result.isOverride).toBe(false);
  });

  it("returns the blue token for organizations without an override", () => {
    const result = resolveRelationshipFrameColor(baseContact({ entityType: "organization" }));
    expect(result.cssColor).toBe("var(--blue)");
    expect(result.isOverride).toBe(false);
  });

  it("renders saved palette colors, including bare names from older clients", () => {
    expect(resolveRelationshipFrameColor(baseContact({ color: "--pink" }))).toEqual({ cssColor: "var(--pink)", isOverride: true });
    expect(contactColorCss("blue")).toBe("var(--blue)");
    expect(relationshipColorTokenValue("Amber")).toBe("--amber");
    expect(relationshipColorTokenValue("--purple")).toBeNull();
    expect(contactColorCss("not-a-color")).toBeNull();
  });

  it("returns the override hex and flags isOverride when a color is set", () => {
    const result = resolveRelationshipFrameColor(baseContact({ color: "#ff00aa" }));
    expect(result.cssColor).toBe("#ff00aa");
    expect(result.isOverride).toBe(true);
  });
});