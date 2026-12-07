import { describe, expect, it } from "vitest";
import { normalizeTriagePriority } from "./email-triage-normalization";

describe("email triage normalization", () => {
  it("preserves legacy priority intent", () => {
    expect(normalizeTriagePriority(undefined, "needs_reply")).toBe("high");
  });
});
