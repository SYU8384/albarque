import { describe, expect, it } from "vitest";
import { normalizeSentEmailLearningResult } from "./email-learning";

describe("normalizeSentEmailLearningResult", () => {
  it("keeps bounded language-specific style and only high-confidence normal activity", () => {
    expect(normalizeSentEmailLearningResult({
      writingProfile: {
        language: "ja",
        guidance: "Use concise, polite Japanese business prose. Never include addresses such as alice@example.com."
      },
      activities: [
        { summary: "Confirmed the project review for Friday.", confidence: "high", sensitivity: "normal", occurredAt: "2026-09-03T00:00:00.000Z" },
        { summary: "Discussed a medical appointment.", confidence: "high", sensitivity: "sensitive" },
        { summary: "Maybe changing plans.", confidence: "low", sensitivity: "normal" }
      ]
    }, "ja")).toEqual({
      writingProfile: { language: "ja", guidance: "Use concise, polite Japanese business prose. Never include addresses such as." },
      activities: [{ summary: "Confirmed the project review for Friday.", occurredAt: "2026-09-03T00:00:00.000Z" }]
    });
  });
});
