import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), google: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));
vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.google }));

import { lookupChatCalendar } from "./chat-calendar-lookup";

const window = { start: "2026-11-02T00:00:00+09:00", end: "2026-11-09T00:00:00+09:00" };
beforeEach(() => vi.resetAllMocks());

it("reports real lookup start before reading owner-scoped local and connected events", async () => {
  const progress = vi.fn();
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [{
      id: "local", title: "Albarque event", starts_at: "2026-11-06T00:00:00Z",
    }] }),
  };
  mocks.from.mockImplementation(() => {
    expect(progress).toHaveBeenCalledWith("calendar");
    return query;
  });
  mocks.google.mockResolvedValue([{ id: "google:1", title: "Google event", startsAt: "2026-11-05T00:00:00Z" }]);

  const result = await lookupChatCalendar("owner", window, progress);
  expect(query.eq).toHaveBeenCalledWith("user_id", "owner");
  expect(query.lt).toHaveBeenCalledWith("starts_at", "2026-11-08T15:00:00.000Z");
  expect(query.or).toHaveBeenCalledWith("starts_at.gte.2026-11-01T15:00:00.000Z,ends_at.gt.2026-11-01T15:00:00.000Z");
  expect(result).toMatchObject({
    events: [{ id: "google:1", source: "googlePrimary" }, { id: "local", source: "albarque" }],
    coverage: { albarque: "checked", googlePrimary: "checked", truncated: false },
  });
});

it.each([
  { ...window, start: "2026-11-02" },
  { ...window, end: window.start },
  { ...window, end: "2026-12-09T00:00:00+09:00" },
  { ...window, owner: "another-user" },
])("rejects invalid windows before reporting progress or reading data", async args => {
  const progress = vi.fn();
  expect(await lookupChatCalendar("owner", args, progress)).toHaveProperty("error");
  expect(progress).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.google).not.toHaveBeenCalled();
});

it("labels period markers so the model does not treat them as events to attend", async () => {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [{ id: "seminar", title: "Hale Seminar", starts_at: "2026-11-06T06:05:00Z", ends_at: "2026-11-06T07:45:00Z" }] }),
  };
  mocks.from.mockReturnValue(query);
  mocks.google.mockResolvedValue([{ id: "google:term", title: "📚 First term ends", startsAt: "2026-11-02T00:00:00+09:00", endsAt: "2026-11-03T00:00:00+09:00", allDay: false }]);
  const result = await lookupChatCalendar("owner", window);
  expect(query.select).toHaveBeenCalledWith(expect.stringContaining("kind"));
  expect(result.events).toEqual([
    expect.objectContaining({ id: "google:term", blocksTime: false, periodMarker: true }),
    expect.objectContaining({ id: "seminar", blocksTime: true }),
  ]);
  expect(result.events?.[1]).not.toHaveProperty("periodMarker");
});
