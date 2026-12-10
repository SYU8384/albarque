import { describe, expect, it, vi } from "vitest";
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

describe("drainSentEmailLearning", () => {
  it("leaves the jobs waiting while AI is not ready", async () => {
    const { drainSentEmailLearning } = await import("./email-learning");
    const rpc = vi.fn();
    await expect(drainSentEmailLearning({ rpc } as never, async () => "cooling_down")).resolves.toEqual({ processed: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("claims due jobs once AI is ready", async () => {
    const { drainSentEmailLearning } = await import("./email-learning");
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    await expect(drainSentEmailLearning({ rpc } as never, async () => "ready")).resolves.toEqual({ processed: 0 });
    expect(rpc).toHaveBeenCalledWith("om_claim_email_learning_jobs", { p_limit: 5 });
  });
});
