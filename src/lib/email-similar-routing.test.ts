import { describe, expect, it } from "vitest";
import { similarEmailRuleDraft } from "./email-similar-routing";

describe("similar-email routing", () => {
  it("rejects unsupported or incomplete URL seeds", () => {
    expect(similarEmailRuleDraft("sender_domain", "example.com", "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", " ", "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", "x".repeat(1001), "fyi")).toBeNull();
    expect(similarEmailRuleDraft("exact_sender", "sender@example.com", "unknown")).toBeNull();
  });

  it("seeds a Keep out rule for the status the email is in", () => {
    expect(similarEmailRuleDraft("exact_sender", "dana@example.com", "suggestions", { keepOut: true })?.target)
      .toEqual({ kind: "exclude_workflow", view: "suggestions" });
    expect(similarEmailRuleDraft("exact_sender", "dana@example.com", "spam", { keepOut: true })).toBeNull();
  });
});
