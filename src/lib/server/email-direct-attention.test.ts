import { describe, expect, it } from "vitest";
import { directPersonalAttention } from "./email-direct-attention";

const event = (patch: Partial<Parameters<typeof directPersonalAttention>[0]> = {}) => ({
  from: "Dana <dana@partner.example>", subject: "Lunch", text: "", html: "", to: ["me@example.org"], cc: [], ...patch,
});

describe("directPersonalAttention", () => {
  it.each([
    "Are you free on Thursday?",
    "Could you send me the slides",
    "木曜日はご都合いかがでしょうか",
    "你明天有空吗",
  ])("finds a direct question: %s", (text) => {
    expect(directPersonalAttention(event({ text }), { authoredText: text })).toBe("direct_question");
  });

  it("finds a reply to an email you sent, even without a question", () => {
    expect(directPersonalAttention(event(), { authoredText: "I changed section 3.", conversation: [{ direction: "outgoing" }, { direction: "incoming" }] })).toBe("reply_to_you");
    expect(directPersonalAttention(event({ from: "support@vendor.example" }), { authoredText: "We fixed it.", answersOwnEmail: true })).toBe("reply_to_you");
  });

  it("ignores statements, thank-yous, lists, automated senders and large sends", () => {
    expect(directPersonalAttention(event(), { authoredText: "The office is closed Friday." })).toBeUndefined();
    expect(directPersonalAttention(event({ text: "Thanks!" }), { authoredText: "Thanks!", answersOwnEmail: true })).toBeUndefined();
    expect(directPersonalAttention(event({ listId: "news.example" }), { authoredText: "Ready?" })).toBeUndefined();
    expect(directPersonalAttention(event({ from: "no-reply@service.example" }), { authoredText: "Ready?", answersOwnEmail: true })).toBeUndefined();
    expect(directPersonalAttention(event({ from: "info@shop.example" }), { authoredText: "Ready for the holidays?" })).toBeUndefined();
    expect(directPersonalAttention(event({ to: Array.from({ length: 7 }, (_, i) => `p${i}@example.org`) }), { authoredText: "Who is free?" })).toBeUndefined();
  });
});
