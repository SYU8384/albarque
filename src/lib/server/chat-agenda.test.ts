import { beforeEach, describe, expect, it, vi } from "vitest";
import { managerChatStarters } from "../manager-chat-starters";
import { agendaPeriod, readChatAgenda } from "./chat-agenda";

const mocks = vi.hoisted(() => ({
  from: vi.fn(), eq: vi.fn(), lt: vi.fn(), or: vi.fn(), order: vi.fn(),
  google: vi.fn(), status: vi.fn(),
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));
vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.google }));
vi.mock("./calendar-connector", () => ({ getCalendarConnectorStatus: mocks.status }));

const now = new Date("2026-11-01T16:00:00Z"); // Monday in Tokyo, Sunday in UTC.
beforeEach(() => {
  mocks.from.mockReturnValue({ select: () => ({ eq: mocks.eq }) });
  mocks.eq.mockReturnValue({ lt: mocks.lt });
  mocks.lt.mockReturnValue({ or: mocks.or });
  mocks.or.mockReturnValue({ order: mocks.order });
  mocks.order.mockResolvedValue({ data: [], error: null });
  mocks.google.mockReset().mockResolvedValue([]);
  mocks.status.mockResolvedValue({ reauthRequired: false });
});

describe("direct chat agenda", () => {
  it.each([
    ["What is my schedule this week", "this week"],
    ["What's on my calendar today?", "today"],
    ["Show my agenda for tomorrow.", "tomorrow"],
    ["我明天有什么安排？", "tomorrow"],
    ["Can I fit in a meeting today?", undefined],
    ["Move my appointment tomorrow", undefined],
    ["What is my schedule today and next week?", undefined],
  ])("routes %s to %s", (message, expected) => expect(agendaPeriod(message)).toBe(expected));

  it("uses the owner and local week, merges calendars, and respects exclusive ends", async () => {
    mocks.order.mockResolvedValue({ error: null, data: [
      { title: "Past", starts_at: "2026-11-01T14:00:00Z", ends_at: "2026-11-01T15:00:00Z" },
      { title: "Local", starts_at: "2026-11-01T17:00:00Z", location: "Room 1" },
      { title: "Next week", starts_at: "2026-11-08T15:00:00Z" },
    ] });
    mocks.google.mockResolvedValue([
      { title: "Google all-day", startsAt: "2026-11-02", endsAt: "2026-11-03", allDay: true, readOnly: true },
      { title: "Ended Sunday", startsAt: "2026-11-01", endsAt: "2026-11-02", allDay: true, readOnly: true },
    ]);
    const reply = await readChatAgenda("owner", "this week", "Asia/Tokyo", false, now);
    expect(mocks.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(mocks.google).toHaveBeenCalledWith("owner", expect.any(Number), expect.any(Number));
    expect(reply).toContain("All day · Google all-day");
    expect(reply).toContain("2:00 AM · Local · Room 1");
    expect(reply).not.toMatch(/Past|Next week|Ended Sunday/);
  });

  it("keeps tomorrow's local results when Google is unavailable", async () => {
    mocks.order.mockResolvedValue({ error: null, data: [
      { title: "Today only", starts_at: "2026-11-02T14:59:00Z" },
      { title: "Tomorrow event", starts_at: "2026-11-02T15:00:00Z" },
    ] });
    mocks.google.mockRejectedValue(new Error("unavailable"));
    const reply = await readChatAgenda("owner", "tomorrow", "Asia/Tokyo", false, now);
    expect(reply).toContain("Tomorrow event");
    expect(reply).not.toContain("Today only");
    expect(reply).toContain("Google Calendar could not be checked.");
  });
});

for (const locale of ["en", "zh-CN", "ja"]) {
  it.each(managerChatStarters(locale))(`resolves ${locale} starter $id through the actual owner-scoped calendar reader`, async starter => {
    const period = agendaPeriod(starter.prompt);
    expect(period).toBe(starter.id === "today" ? "today" : "this week");
    mocks.order.mockResolvedValue({ error: null, data: [
      { title: "Owned research meeting", starts_at: "2026-11-02T01:00:00Z", ends_at: "2026-11-02T02:00:00Z" },
      { title: "Outside window", starts_at: "2026-11-10T01:00:00Z" },
    ] });
    mocks.google.mockResolvedValue([{ title: "Owned Google event", startsAt: "2026-11-02T03:00:00Z" }]);
    const answer = await readChatAgenda("signed-in-owner", period!, "Asia/Tokyo", locale, now);
    expect(mocks.eq).toHaveBeenCalledWith("user_id", "signed-in-owner");
    expect(mocks.google).toHaveBeenCalledWith("signed-in-owner", expect.any(Number), expect.any(Number));
    expect(answer).toContain("Owned research meeting");
    expect(answer).toContain("Owned Google event");
    expect(answer).not.toContain("Outside window");
    expect(answer).toContain("Asia/Tokyo");
    expect(answer).toContain("](/calendar)");
    expect(answer).toContain(locale === "ja" ? "確認しました" : locale === "zh-CN" ? "已查询" : "Checked Albarque");
  });
}
it("explains disconnected calendars instead of implying full availability", async () => {
  mocks.google.mockResolvedValue(undefined);
  const reply = await readChatAgenda("owner", "today", "Asia/Tokyo", "en", now);
  expect(reply).toContain("Google Calendar is not connected");
  expect(reply).toContain("No events in this period on the calendars checked");
});
it("does not return an empty schedule when the local calendar read fails", async () => {
  mocks.order.mockResolvedValue({data:null,error:{message:"database offline"}});
  await expect(readChatAgenda("owner", "today", "Asia/Tokyo", "en", now)).rejects.toThrow("Could not load");
});

it("reports a disconnected reauthorization state as unavailable", async () => {
  mocks.google.mockResolvedValue(undefined);
  mocks.status.mockResolvedValue({reauthRequired:true});
  const reply = await readChatAgenda("owner", "today", "Asia/Tokyo", "ja", now);
  expect(reply).toContain("確認できませんでした");
  expect(reply).not.toContain("未接続");
});
