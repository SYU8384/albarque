import { describe, expect, it } from "vitest";
import { similarEmailRuleDraft } from "./email-similar-routing";

describe("similar-email routing", () => {
  it("rejects unsupported or incomplete URL seeds", () => {
    expect(similarEmailRuleDraft("sender_domain", "example.com", "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", " ", "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", "x".repeat(1001), "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", "sender@example.com", "unknown")).toBeNull();
  });
});
