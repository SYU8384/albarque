import { describe, expect, it } from "vitest";
import { ticketCalendarSuggestion } from "./ticket-calendar";

const now = Date.parse("2026-11-06T00:00:00Z");
const receipt = {
  subject: "Your tickets for Candlelight : The World of Joe Hisaishi",
  receivedAt: "2026-11-03T00:00:00Z",
  body: "View in browser",
  html: "<div>Candlelight : The World of Joe Hisaishi</div><div>Sat 07 Nov - 05:30 PM</div><div>観世能楽堂</div><div>View my tickets</div>",
};
describe("ticket calendar evidence", () => {
  it("uses the dated HTML ticket fields and leaves the end open", () => {
    expect(ticketCalendarSuggestion(receipt, "Asia/Tokyo", now)).toEqual({
      title: "Candlelight : The World of Joe Hisaishi",
      startsAt: "2026-11-07T08:30:00.000Z", location: "観世能楽堂", timeZone: "Asia/Tokyo",
    });
  });
  it("rejects promotions, elapsed starts, incorrect weekdays and ambiguous tickets", () => {
    const parse = (overrides: Partial<typeof receipt>, reference = now) =>
      ticketCalendarSuggestion({ ...receipt, ...overrides }, "Asia/Tokyo", reference);
    expect(parse({ subject: "Tickets on sale for Candlelight" })).toBeUndefined();
    expect(parse({}, Date.parse("2026-11-08T00:00:00Z"))).toBeUndefined();
    expect(parse({ html: receipt.html.replace("Sat", "Mon") })).toBeUndefined();
    expect(parse({ html: receipt.html + "<div>Sun 08 Nov - 05:30 PM</div><div>観世能楽堂</div>" })).toBeUndefined();
    expect(parse({ body: "The performance has been canceled." })).toBeUndefined();
  });
});
