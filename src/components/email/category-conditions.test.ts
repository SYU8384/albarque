import { describe, expect, it } from "vitest";
import { emptyCategoryConditionGroups, filledConditionGroups } from "./category-conditions";

describe("category conditions without AI", () => {
  it("starts with one empty sender condition", () => {
    expect(emptyCategoryConditionGroups()).toEqual([{ conditions: [{ matchType: "exact_sender", matchValue: "" }] }]);
  });

  it("keeps only filled, literal conditions and drops empty groups", () => {
    expect(filledConditionGroups([
      { conditions: [{ matchType: "exact_sender", matchValue: "  a@example.com " }, { matchType: "subject_contains", matchValue: " " }] },
      { conditions: [{ matchType: "semantic_matches", matchValue: "invoices" }] },
      { conditions: [{ matchType: "list_id", matchValue: "" }] },
    ])).toEqual([{ conditions: [{ matchType: "exact_sender", matchValue: "a@example.com" }] }]);
  });
});
