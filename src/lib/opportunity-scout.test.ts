import { describe, expect, it } from "vitest";
import {
  compileCandidateResearchQuery,
  compileOutreachQueries,
  normalizeOutreachBrief,
  normalizePublicBusinessEmail,
} from "./opportunity-scout";

describe("Opportunity Scout brief and query compiler", () => {
  it("normalizes an editable structured brief without inventing missing values", () => {
    const brief = normalizeOutreachBrief({
      rawRequest: "Find sustainable beauty collaborations in Japan.",
      location: "Japan",
      topics: ["Sustainable beauty"],
      minimumRate: 80000,
      rateCurrency: "jpy",
    });
    expect(brief.location).toBe("Japan");
    expect(brief.topics).toEqual(["sustainable beauty"]);
    expect(brief.minimumRate).toBe(80000);
    expect(brief.rateCurrency).toBe("JPY");
    expect(brief.startsAt).toBeNull();
    expect(brief.deliverables).toEqual([]);
    expect(brief.structuringStatus).toBe("structured");
  });

  it("never sends the raw request, rates, exclusions, email addresses, or secrets into search queries", () => {
    const brief = normalizeOutreachBrief({
      rawRequest: "Private note with raw@example.com and API key SECRET-123.",
      location: "Tokyo",
      collaborationTypes: ["paid reels"],
      topics: ["beauty", "raw@example.com"],
      channels: ["Instagram"],
      minimumRate: 80000,
      exclusions: ["Do not contact Example Corp"],
      preferences: ["API_KEY abcdef123456", "women-founded"],
    });
    const compiled = compileOutreachQueries(brief);
    const emitted = compiled.map((item) => item.query).join("\n");
    expect(emitted).toContain("beauty");
    expect(emitted).toContain("tokyo");
    expect(emitted).not.toContain("raw@example.com");
    expect(emitted).not.toContain("80000");
    expect(emitted).not.toContain("Example Corp");
    expect(emitted).not.toContain("abcdef123456");
    expect(compiled.some((item) => item.redactedFields.includes("topic"))).toBe(true);
    expect(compiled.some((item) => item.redactedFields.includes("preference"))).toBe(true);
  });

  it("requires at least one safe structured search field", () => {
    const brief = normalizeOutreachBrief({ rawRequest: "raw@example.com" });
    expect(() => compileOutreachQueries(brief)).toThrow(/safe structured/i);
  });

  it("builds bounded candidate follow-up queries and validates email syntax", () => {
    expect(compileCandidateResearchQuery("Acme Beauty", "https://www.acme.example/about")).toBe("Acme Beauty site:acme.example partnerships contact");
    expect(normalizePublicBusinessEmail(" PARTNERS@ACME.EXAMPLE ")).toBe("partners@acme.example");
    expect(normalizePublicBusinessEmail("not an email")).toBeNull();
  });
});
