// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ token: vi.fn(), pages: vi.fn(), from: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));
vi.mock("./calendar-connector", () => ({ getGoogleCalendarAccessToken: mocks.token }));
vi.mock("./google-calendar-read", () => ({ readGoogleCalendarPages: mocks.pages }));
vi.mock("./google-calendar-sync", () => ({ GOOGLE_CALENDAR_EVENTS_URL: "https://www.googleapis.com/calendar/v3/calendars/primary/events" }));
import { listPrimaryCalendarOccurrences, loadUpdatesCalendarContext } from "./updates-calendar-context";
import { calendarNoticeDays } from "@/lib/updates-calendar-dates";

beforeEach(() => vi.resetAllMocks());

function mockWorkspaceCalendar() {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  mocks.from.mockReturnValue(query);
  return query;
}
it("makes literal participant names available only for requested learning and excludes declined/self/sync copies", async () => {
  mocks.token.mockResolvedValue("fixture-token");
  mocks.pages.mockResolvedValue([
    { id: "a", summary: "Research group", start: { dateTime: "2026-11-01T10:00:00Z" }, organizer: { displayName: "Aya" },
      attendees: [{ displayName: "Owner", self: true }, { displayName: "Declined", responseStatus: "declined" }, { displayName: "Seito" }, { displayName: "Aya" }] },
    { id: "b", summary: "Research group", start: { dateTime: "2026-11-01T10:00:00Z" }, extendedProperties: { private: { albarqueCalendarItemId: "owned" } } },
    { id: "c", summary: "Cancelled", status: "cancelled", start: { dateTime: "2026-11-01T10:00:00Z" } },
  ]);
  const learning = await listPrimaryCalendarOccurrences("owner", 0, Date.now(), undefined, { includePeople: true });
  expect(learning).toHaveLength(1); expect(learning?.[0].participants).toEqual(["Aya", "Seito"]);
  const ordinary = await listPrimaryCalendarOccurrences("owner", 0, Date.now());
  expect(ordinary?.[0]).not.toHaveProperty("participants");
});

it("checks ordinary reminders against connected and local calendar records", async () => {
  mocks.token.mockResolvedValue("fixture-token");
  mocks.pages.mockResolvedValue([{id:"icc",summary:"ICC Japanese Chat Club",start:{dateTime:"2026-11-10T15:15:00+09:00"},end:{dateTime:"2026-11-10T16:15:00+09:00"}}]);
  const now=Date.parse("2026-11-09T00:00:00+09:00");
  const context=await loadUpdatesCalendarContext("owner",[{title:"Other event",startsAt:"2026-11-11T10:00:00+09:00"}],now);
  expect(mocks.token).toHaveBeenLastCalledWith("owner");
  expect(context.connectedCalendarAvailable).toBe(true);
  expect(context.occurrences.map(event=>event.title)).toEqual(["ICC Japanese Chat Club","Other event"]);
  expect(context.from).toBe(new Date(now).toISOString());
});
it("distinguishes an empty calendar from unavailable coverage and filters declined events", async () => {
  mocks.token.mockResolvedValue("fixture-token"); mocks.pages.mockResolvedValue([]);
  expect(await loadUpdatesCalendarContext("owner",[])).toMatchObject({connectedCalendarAvailable:true,occurrences:[]});
  mocks.pages.mockRejectedValue(new Error("provider unavailable"));
  expect(await loadUpdatesCalendarContext("owner",[])).toMatchObject({connectedCalendarAvailable:false,occurrences:[]});
  mocks.pages.mockResolvedValue([{id:"declined",summary:"Club",start:{dateTime:"2026-11-10T15:15:00+09:00"},attendees:[{self:true,responseStatus:"declined"}]}]);
  expect((await loadUpdatesCalendarContext("owner",[],Date.parse("2026-11-09"))).occurrences).toEqual([]);
});
it("reports bounded coverage rather than claiming absence beyond supplied events", async () => {
 mocks.token.mockResolvedValue(null);
 const local=Array.from({length:50},(_,i)=>({title:"Event "+i,startsAt:new Date(Date.parse("2026-11-10")+i*3600000).toISOString()}));
 const context=await loadUpdatesCalendarContext("owner",local,Date.parse("2026-11-09"));
 expect(context).toMatchObject({connectedCalendarAvailable:false,truncated:true});
 expect(context.occurrences.length).toBeLessThanOrEqual(48);
 expect(Buffer.byteLength(JSON.stringify(context.occurrences))).toBeLessThanOrEqual(6000);
});
it("keeps holiday context but distinguishes memo entries and transparent events from commitments", async () => {
 mocks.token.mockResolvedValue("fixture-token");
 mocks.pages.mockResolvedValue([
  {id:"holiday",summary:"Special University Holiday",start:{date:"2026-12-25"},end:{date:"2026-12-26"}},
  {id:"free",summary:"Optional reference",transparency:"transparent",start:{dateTime:"2026-12-25T12:00:00Z"}},
  {id:"class",summary:"TA for Prof Hale",start:{dateTime:"2026-12-25T13:00:00Z"}},
 ]);
 const context=await loadUpdatesCalendarContext("owner",[{title:"Winter Holidays",startsAt:"2026-12-22",endsAt:"2027-01-06",allDay:true}],Date.parse("2026-11-10"));
 expect(context.occurrences.map(e=>[e.title,e.blocksTime])).toEqual([["Winter Holidays",false],["Special University Holiday",false],["Optional reference",false],["TA for Prof Hale",true]]);
});

it("looks up the dates in a notice even when earlier events fill the preview", async () => {
  mocks.token.mockResolvedValue("fixture-token");
  const query = mockWorkspaceCalendar();
  const briefing = { id: "pwc", summary: "PwC Actuarial Group briefing", start: { dateTime: "2026-11-27T18:55:00+09:00" } };
  const earlier = Array.from({ length: 55 }, (_, i) => ({
    id: String(i), summary: "Earlier event " + i, start: { dateTime: "2026-11-12T15:00:00+09:00" },
  }));
  mocks.pages.mockImplementation(async (url: URL) => {
    const from = Date.parse(url.searchParams.get("timeMin") ?? "");
    const to = Date.parse(url.searchParams.get("timeMax") ?? "");
    return [...earlier, briefing].filter(event => Date.parse(event.start.dateTime) >= from && Date.parse(event.start.dateTime) < to);
  });
  const now = Date.parse("2026-11-11T09:00:00+09:00");
  const context = await loadUpdatesCalendarContext("owner", [], now, {
    subject: "11\u670827\u65e5\uff08\u91d1\uff09 PwC Actuarial Group briefing",
    text: "Applications close Nov 25. The briefing is on November 27, 18:55\u201320:35.",
    receivedAt: "2026-11-11T08:00:00+09:00",
    timeZone: "Asia/Tokyo",
  });
  expect(context.occurrences.map(event => event.title)).toEqual([briefing.summary]);
  expect(query.eq).toHaveBeenCalledWith("user_id", "owner");
  expect(mocks.token).toHaveBeenCalledExactlyOnceWith("owner");
  expect(query.or).toHaveBeenCalledWith(expect.stringContaining("starts_at.gte.2026-11-26T15:00:00.000Z,starts_at.lt.2026-11-27T15:00:00.000Z"));
  expect(query.or).toHaveBeenCalledWith(expect.stringContaining("all_day.eq.true,starts_at.gte.2026-11-27T00:00:00.000Z"));
  expect(context).toMatchObject({ checkedDays: expect.arrayContaining([
    expect.objectContaining({ date: "2026-11-27", albarque: "checked", googlePrimary: "checked", truncated: false }),
  ]) });
});

it("retains a future date outside the preview and reports coverage per day", async () => {
  const query = mockWorkspaceCalendar();
  query.abortSignal.mockResolvedValueOnce({ data: null, error: { message: "read failed" } });
  query.abortSignal.mockResolvedValueOnce({ data: [{
    title: "Local conference", starts_at: "2027-04-05T12:00:00Z", kind: "event", all_day: true,
  }], error: null });
  mocks.token.mockResolvedValue("fixture-token");
  mocks.pages.mockImplementation(async (url: URL) => {
    if (url.searchParams.get("timeMin") === "2027-04-04T15:00:00.000Z") throw new Error("provider unavailable");
    return Array.from({ length: 55 }, (_, i) => ({
      id: String(i), summary: "Earlier event " + i, start: { dateTime: "2027-03-15T15:00:00+09:00" },
    }));
  });
  const context = await loadUpdatesCalendarContext("owner", [], Date.parse("2026-11-11"), {
    subject: "Conference on 5 April 2027", text: "Register by 2027-03-15.", timeZone: "Asia/Tokyo",
  });
  expect(context.checkedDays).toMatchObject([
    { date: "2027-03-15", albarque: "unavailable", googlePrimary: "checked", truncated: true },
    { date: "2027-04-05", albarque: "checked", googlePrimary: "unavailable", truncated: false },
  ]);
  expect(context.occurrences.at(-1)).toMatchObject({ title: "Local conference", allDay: true });
});

it("uses local midnight across DST and avoids inferring years from forwarded messages", () => {
  const notice = { subject: "November 1, 2026", text: "", timeZone: "America/New_York" };
  const now = Date.parse("2026-10-31T15:00:00Z");
  expect(calendarNoticeDays(notice, now)).toEqual([
    { date: "2026-11-01", from: "2026-11-01T04:00:00.000Z", through: "2026-11-02T05:00:00.000Z" },
  ]);
  expect(calendarNoticeDays({ ...notice, subject: "Fwd: November 1", receivedAt: "2026-10-31" }, now)).toEqual([]);
});
