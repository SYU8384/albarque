import { describe, expect, it } from "vitest";
import type { RelationshipTag } from "./types";
import { filterRelationshipTagSuggestions, normalizeRelationshipTagLabel, relationshipTagLabel } from "./relationship-tags";

const tag = (id: string, label: string, count = 0): RelationshipTag => ({
  id, label, contactIds: Array.from({ length: count }, (_, index) => `contact-${index}`), createdAt: "2026-11-09", updatedAt: "2026-11-09",
});

describe("relationship tags", () => {
  it("normalizes spacing, compatibility characters, and case without merging display names", () => {
    expect(normalizeRelationshipTagLabel("  Research   Collaborator ")).toBe("research collaborator");
    expect(relationshipTagLabel("  Research   Collaborator ")).toBe("Research Collaborator");
    expect(() => relationshipTagLabel(" ")).toThrow();
    expect(() => relationshipTagLabel("x".repeat(41))).toThrow();
  });

  it("ranks existing matches, excludes selected tags, and prevents normalized duplicates", () => {
    const tags = [tag("former", "Former professor", 1), tag("prof", "Professor", 3), tag("research", "Research collaborator", 2)];
    expect(filterRelationshipTagSuggestions(tags, "prof").matches.map(item => item.id)).toEqual(["prof", "former"]);
    expect(filterRelationshipTagSuggestions(tags, " professor ").canCreate).toBe(false);
    expect(filterRelationshipTagSuggestions(tags, "mentor").canCreate).toBe(true);
    expect(filterRelationshipTagSuggestions(tags, "", ["prof"]).matches.some(item => item.id === "prof")).toBe(false);
  });
});
