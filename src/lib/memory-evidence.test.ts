import { expect, it } from "vitest";
import { memoryEvidenceHref } from "./memory-evidence";
it("keeps exact email and Notes destinations while withholding unsupported links", () => {
  expect(memoryEvidenceHref({ sourceType: "gmail", sourceId: "message 1" })).toBe("/inbox?message=message%201");
  expect(memoryEvidenceHref({ sourceType: "note", sourceId: "n" })).toBe("/knowledge?view=notes");
  for (const sourceType of ["chat", "calendar", "system"]) expect(memoryEvidenceHref({ sourceType, sourceId: "calendar:owned" })).toBeUndefined();
});
