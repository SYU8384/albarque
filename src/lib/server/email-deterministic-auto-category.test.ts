import { describe, expect, it } from "vitest";
import type { EmailLabelSummary } from "@/lib/types";
import { deterministicAutoCategoryLabelIds } from "./email-triage-label-policy";

const hollin = { id: "hollin", slug: "hollin", name: "Hollin", kind: "custom", status: "active", isHidden: false, applicationMode: "auto", routingInstructions: "All email from hollin.jp", counterexamples: "" } as EmailLabelSummary;
const message = { sender: "system@list.hollin.jp", normalized_from_email: "system@list.hollin.jp", subject: "MyHollin notice", text_body: "" };

describe("deterministic inbound auto categories", () => {
  it("applies Hollin to a visible sender subdomain before workflow triage", () => {
    expect(deterministicAutoCategoryLabelIds([hollin], [], message)).toEqual(["hollin"]);
  });

  it("does not match body-only domain mentions or explicit dismissals", () => {
    expect(deterministicAutoCategoryLabelIds([hollin], [], { ...message, sender: "notifications@github.com", normalized_from_email: "notifications@github.com", text_body: "A notice about hollin.jp" })).toEqual([]);
    expect(deterministicAutoCategoryLabelIds([hollin], [{ ...hollin, assignmentState: "dismissed" }], message)).toEqual([]);
  });
});
