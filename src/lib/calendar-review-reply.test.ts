import { expect, it } from "vitest";
import { calendarReviewPrompt, parseCalendarReviewReply } from "./calendar-review-reply";

it("uses the chosen Manager preset in the interface language", () => {
  expect(calendarReviewPrompt("en", "warm_friend")).toContain("Want me to pop it");
  expect(calendarReviewPrompt("en", "sharp_manager")).toMatch(/^Add this/);
  expect(calendarReviewPrompt("ja", "strict_professional")).toContain("こちらの予定");
});

it("recognizes only direct approval and skip decisions", () => {
  expect(parseCalendarReviewReply("Yes please!")).toEqual({ action: "accept" });
  expect(parseCalendarReviewReply("Use the placeholder")).toEqual({ action: "placeholder" });
  expect(parseCalendarReviewReply("不用")).toEqual({ action: "skip" });
});

it.each([
  "Yes, if the email says 7", "No, add it at 7", "18:30 or 19:30", "It ends at 7", "Add it, it ends at 7 PM",
  "Give it 90 minutes", "90分", "下午7点", "午後7時", "5 PM", "0 minutes",
  "📍 Venue: Christ Shinagawa Church - Gloria Chapel ⏳ Duration: Approximately 60 minutes. Doors open 30 minutes",
])("sends %s to the conversation instead of rejecting it or treating it as approval", text => {
  expect(parseCalendarReviewReply(text)).toEqual({ action: "chat" });
});
