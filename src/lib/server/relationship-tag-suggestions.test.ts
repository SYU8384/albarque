import { describe, expect, it } from "vitest";
import { parseRelationshipTagAssessment } from "./relationship-tag-suggestions";

const input = {
  contacts: new Set(["person"]),
  tags: new Set(["tag"]),
  sourceText: "Clara will cohost the research seminar with me.",
};
const valid = JSON.stringify({ suggestions: [{ contactId: "person", tagId: "tag", quote: "cohost the research seminar" }] });

describe("relationship tag assessment parsing", () => {
  it("accepts only existing people/tags with literal source evidence and deduplicates pairs", () => {
    expect(parseRelationshipTagAssessment(valid, input)).toEqual([{ contactId: "person", tagId: "tag", quote: "cohost the research seminar" }]);
    expect(parseRelationshipTagAssessment(JSON.stringify({ suggestions: [
      { contactId: "person", tagId: "tag", quote: "cohost the research seminar" },
      { contactId: "person", tagId: "tag", quote: "cohost the research seminar" },
    ] }), input)).toHaveLength(1);
  });

  it("rejects unknown targets, fabricated evidence, malformed output, and excess suggestions", () => {
    expect(() => parseRelationshipTagAssessment(JSON.stringify({ suggestions: [{ contactId: "other", tagId: "tag", quote: "cohost the research seminar" }] }), input)).toThrow("unknown target");
    expect(() => parseRelationshipTagAssessment(JSON.stringify({ suggestions: [{ contactId: "person", tagId: "tag", quote: "invented evidence" }] }), input)).toThrow("literal source evidence");
    expect(() => parseRelationshipTagAssessment("not json", input)).toThrow();
    expect(() => parseRelationshipTagAssessment(JSON.stringify({ suggestions: Array.from({ length: 5 }, () => ({ contactId: "person", tagId: "tag", quote: "cohost the research seminar" })) }), input)).toThrow("Invalid relationship tag assessment");
  });
});
