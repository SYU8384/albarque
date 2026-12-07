// @vitest-environment node
import { describe, expect, it } from "vitest";
import { externalRecipientDomains } from "./email-recipient-domains";

describe("externalRecipientDomains", () => {
  it("identifies recipient domains that differ from the sender domain", () => {
    expect(
      externalRecipientDomains("me@hollin.jp", [
        "colleague@hollin.jp",
        "partner@gmail.com",
        "vendor@example.org",
        "another@GMAIL.COM",
      ]),
    ).toEqual(["example.org", "gmail.com"]);
  });

  it("returns empty array when all recipients share the sender domain or sender is missing", () => {
    expect(externalRecipientDomains("me@hollin.jp", ["a@hollin.jp"])).toEqual([]);
    expect(externalRecipientDomains(undefined, ["a@gmail.com"])).toEqual([]);
  });
});
