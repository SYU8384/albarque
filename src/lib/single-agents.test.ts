import { describe, expect, it } from "vitest";
import { buildSingleAgentsDocument, personalMemorySections } from "./single-agents";

describe("single AGENTS document", () => {
  it("keeps only user-facing sections in the Memory surface and retires legacy routines from exports", () => {
    expect(personalMemorySections.map((section) => section.section)).toEqual([
      "user_profile",
      "preferences",
      "durable_memory"
    ]);

    const document = buildSingleAgentsDocument({
      baseBody: [
        "# AGENTS.md",
        "",
        "## Preferences",
        "- Keep updates concise.",
        "",
        "## Routines",
        "- Check drafts every day.",
        "",
        "## Durable Memory",
        "- Important context."
      ].join("\n"),
      entries: []
    });

    expect(document).toContain("## Preferences");
    expect(document).toContain("## Durable Memory");
    expect(document).not.toContain("## Routines");
    expect(document).not.toContain("Check drafts every day.");
  });
});
