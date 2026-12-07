import { expect, it, vi } from "vitest";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";
import { existingTravelProposalIds } from "./travel-calendar-admission";

vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: vi.fn() }));

const flight = (id: string, title: string, startsAt: string, endsAt: string): ProposedWorkspaceMutation => ({
  id, kind: "create_calendar_item", calendarItem: { title, startsAt, endsAt, kind: "other", allDay: false },
});
const outbound = flight("outbound", "Thai AirAsia X XJ603 Narita to Bangkok", "2026-12-22T11:10:00+09:00", "2026-12-22T16:50:00+07:00");
const inbound = flight("inbound", "Thai AirAsia X XJ600 Bangkok to Narita", "2027-01-04T23:55:00+07:00", "2027-01-05T08:00:00+09:00");
const hotel = flight("stay", "Stay at Example Beach Hotel", "2026-12-24T14:00:00+07:00", "2026-12-30T12:00:00+07:00");
function database(configured = true) {
  const from = vi.fn((table: string) => {
    const data = table === "calendar_connectors" ? (configured ? { status: "configured" } : null)
      : table === "manager_proactive_settings" ? { time_zone: "Asia/Tokyo" } : [];
    const result = Promise.resolve({ data, error: null });
    const query = { select: vi.fn(), eq: vi.fn(), gte: vi.fn(), lt: vi.fn(), maybeSingle: vi.fn(),
      then: result.then.bind(result) };
    for (const method of [query.select, query.eq, query.gte, query.lt, query.maybeSingle]) method.mockReturnValue(query);
    return query;
  });
  return { from } as never;
}

it("blocks the exact Gmail legs and hotel but preserves a different flight on the same day", async () => {
  const googleFields = {
    declined: false, location: undefined, seriesId: undefined, organizer: undefined,
    eventType: "fromGmail", readOnly: true,
  };
  vi.mocked(listPrimaryCalendarOccurrences).mockResolvedValue([
    { id: "google:out", title: "Flight to Bangkok (XJ 603)", startsAt: "2026-12-22T02:10:00Z",
      endsAt: "2026-12-22T09:50:00Z", allDay: false, ...googleFields, transparent: false },
    { id: "google:return", title: "Flight to Tokyo (XJ 600)", startsAt: "2027-01-05T01:55:00+09:00",
      endsAt: "2027-01-05T08:00:00+09:00", allDay: false, ...googleFields, transparent: false },
    { id: "google:stay", title: "Stay at Example Beach Hotel", startsAt: "2026-12-24",
      endsAt: "2026-12-31", allDay: true, ...googleFields, transparent: true },
  ]);
  const other = flight("other", "Flight XJ604", "2026-12-22T11:10:00+09:00", "2026-12-22T16:50:00+07:00");
  expect(await existingTravelProposalIds("owner", [outbound, inbound, hotel, other], database())).toEqual(new Set(["outbound", "inbound", "stay"]));
  expect(listPrimaryCalendarOccurrences).toHaveBeenCalledWith("owner", expect.any(Number), expect.any(Number), expect.any(AbortSignal));
});

it("defers when the connected calendar cannot be read and continues without a connection", async () => {
  vi.mocked(listPrimaryCalendarOccurrences).mockResolvedValue(undefined);
  await expect(existingTravelProposalIds("owner", [outbound], database())).rejects.toThrow("Could not verify");
  expect(await existingTravelProposalIds("owner", [outbound], database(false))).toEqual(new Set());
});
