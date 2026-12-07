import { describe, expect, it } from "vitest";
import { composeTargetFrom, forwardTargetPreview, quotedReplyText } from "./compose-target";
import type { EmailConversationMessage } from "@/lib/types";

const earlier: EmailConversationMessage = {
  id: "earlier", kind: "inbound", source: "stored", fromLabel: "Mina", fromEmail: "mina@example.org",
  toEmails: ["owner@example.org"], ccEmails: ["bob@example.org"], subject: "Lecture",
  occurredAt: "2026-10-18T10:00:00Z", bodyText: "Line one\n\nLine two",
};

describe("compose targets for earlier conversation mail", () => {
  it("copies the addressing a reply or forward needs", () => {
    expect(composeTargetFrom(earlier)).toMatchObject({
      id: "earlier", fromLabel: "Mina", fromEmail: "mina@example.org",
      toEmails: ["owner@example.org"], ccEmails: ["bob@example.org"], bccEmails: [], subject: "Lecture",
    });
    expect(composeTargetFrom({ ...earlier, fromLabel: "" }).fromLabel).toBe("mina@example.org");
  });
  it("quotes an excerpt with an attribution line and a line limit", () => {
    const text = quotedReplyText(earlier, "en");
    expect(text.startsWith("\n\nOn ")).toBe(true);
    expect(text).toContain("Mina wrote:\n> Line one\n>\n> Line two");
    const long = quotedReplyText({ ...earlier, bodyText: Array.from({ length: 50 }, (_, i) => `l${i}`).join("\n") }, "en");
    expect(long.split("\n").filter((line) => line.startsWith(">"))).toHaveLength(41);
    expect(long.endsWith("> …")).toBe(true);
    expect(quotedReplyText({ ...earlier, occurredAt: "", dateLabel: "7/3/2026 7:52 PM" })).toContain("On 7/3/2026 7:52 PM, Mina wrote:");
  });
  it("previews the forwarded earlier email headers and body", () => {
    expect(forwardTargetPreview(composeTargetFrom(earlier))).toBe(
      "From: Mina <mina@example.org>\nTo: owner@example.org\nCc: bob@example.org\nSubject: Lecture\n\nLine one\n\nLine two",
    );
  });
});
