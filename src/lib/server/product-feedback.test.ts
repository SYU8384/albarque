import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));
vi.mock("./product-feedback-runtime", () => ({ runProductFeedbackAnalysis: vi.fn() }));

describe("product-feedback analysis aggregation", () => {
  it("reports broad repetition separately from repeat submissions by one user", async () => {
    const { enrichProductFeedbackAnalysis } = await import("./product-feedback");
    const result = enrichProductFeedbackAnalysis({
      executiveSummary: "The inbox workflow is the clearest issue.",
      themes: [{ title: "Inbox delay", summary: "The inbox feels slow.", feedbackIds: ["a", "b", "c", "d"] }],
      recommendations: [{ title: "Profile the inbox", rationale: "Four reports cite the same delay.", priority: "high", feedbackIds: ["a", "b", "c", "d"] }],
    }, [
      { id: "a", user_id: "user-one" }, { id: "b", user_id: "user-one" },
      { id: "c", user_id: "user-two" }, { id: "d", user_id: "user-three" },
    ] as never);

    expect(result.themes[0]).toMatchObject({
      reportCount: 4,
      distinctUserCount: 3,
      repeatSubmitterCount: 1,
      repeatReportCount: 2,
    });
  });
});
