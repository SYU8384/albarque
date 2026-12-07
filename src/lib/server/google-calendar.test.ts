import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadCalendarSchemeMock = vi.hoisted(() => vi.fn());
vi.mock("./calendar-scheme-store", () => ({ loadCalendarScheme: loadCalendarSchemeMock }));

const getGoogleCalendarAccessTokenMock = vi.hoisted(() => vi.fn());
const getCalendarConnectorStatusMock = vi.hoisted(() => vi.fn());
const createSupabaseAdminMock = vi.hoisted(() => vi.fn());

vi.mock("./calendar-connector", () => ({
  getGoogleCalendarAccessToken: getGoogleCalendarAccessTokenMock,
  getCalendarConnectorStatus: getCalendarConnectorStatusMock
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: createSupabaseAdminMock
}));

import { calendarSchemePreset } from "@/lib/calendar-scheme";
import { getImportedGoogleCalendarEvent, listGoogleCalendarEvents, syncAlbarqueCalendarItemToGoogle, updateImportedGoogleCalendarEvent } from "./google-calendar";

describe("Google Calendar events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadCalendarSchemeMock.mockResolvedValue({ scheme: calendarSchemePreset("simple") });
    getCalendarConnectorStatusMock.mockResolvedValue({ connected: false, reauthRequired: true, proposalEventSyncEnabled: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("prefers a Google event label colour and never requests event bodies", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("eventLabelVersion=1")) return new Response(JSON.stringify({ items: [{ id: "event-1", eventLabelId: "label-1" }] }), { status: 200 });
      if (url.includes("calendarList/primary")) return new Response(JSON.stringify({ backgroundColor: "#0b8043" }), { status: 200 });
      if (url.includes("/calendars/primary?")) return new Response(JSON.stringify({ labelProperties: { eventLabels: [{ id: "label-1", backgroundColor: "#b39ddb" }] } }), { status: 200 });
      if (url.includes("/colors?")) return new Response(JSON.stringify({ event: { "11": { background: "#d50000" } } }), { status: 200 });
      return new Response(JSON.stringify({ items: [{ id: "event-1", summary: "Planning session", start: { dateTime: "2026-08-11T09:00:00.000Z" }, end: { dateTime: "2026-08-11T10:00:00.000Z" }, colorId: "11", htmlLink: "https://calendar.google.com/calendar/event?eid=event-1" }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await listGoogleCalendarEvents("user-1", "2026-08-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z");
    expect(result).toMatchObject({
      connected: true,
      reauthRequired: false,
      events: [{
        id: "event-1",
        title: "Planning session",
        startsAt: "2026-08-11T09:00:00.000Z",
        endsAt: "2026-08-11T10:00:00.000Z",
        allDay: false,
        displayColor: "#b39ddb",
        privateLabelId: "label-1",
        htmlLink: "https://calendar.google.com/calendar/event?eid=event-1",
        albarqueEvent: false
      }]
    });
    expect(result.eventColors).toHaveLength(24);
    expect(result.eventColors.find((color) => color.id === "11")).toMatchObject({ name: "Tomato", background: "#d50000" });
    expect(result).toMatchObject({
      labelAssignmentsVerified: true,
      eventLabels: [{ id: "label-1", backgroundColor: "#b39ddb" }],
    });
    const fields = new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get("fields");
    expect(fields).toContain("extendedProperties/private,etag,status,eventType,locked,organizer/self,guestsCanModify");
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("description");
  });

  const imported = {
    id: "wedding_20260811", etag: '"version-1"', summary: "Wedding", organizer: { self: true },
    start: { date: "2026-08-11" }, end: { date: "2026-08-12" }, recurringEventId: "wedding"
  };

  it.each([false, true])("clears old Google boundary fields on the linked event when allDay=%s", async allDay => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const item = {
      id: "saved-event", title: "Workshop lunch", kind: "other", all_day: allDay,
      starts_at: "2026-12-23T02:45:00Z", ends_at: "2026-12-23T04:45:00Z", external_event_id: "linked-event",
    };
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: item, error: null }) };
    createSupabaseAdminMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
    const fetchMock = vi.fn(async (_url: unknown, request: RequestInit) => {
      const payload = JSON.parse(String(request.body));
      const cleared = [payload.start, payload.end].every(boundary => allDay
        ? boundary.dateTime === null && boundary.timeZone === null
        : boundary.date === null);
      return cleared ? Response.json({ id: item.external_event_id }) : new Response(null, { status: 400 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(syncAlbarqueCalendarItemToGoogle("u1", item.id)).resolves.toEqual({ status: "synced" });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events/linked-event", expect.objectContaining({ method: "PATCH" })
    );
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(payload.start).toEqual(allDay ? { date: "2026-12-23", dateTime: null, timeZone: null } : { date: null, dateTime: item.starts_at });
    expect(payload.end).toEqual(allDay ? { date: "2026-12-24", dateTime: null, timeZone: null } : { date: null, dateTime: item.ends_at });
  });

  it("reads one editable occurrence and patches only supplied fields on the original event", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(imported))
      .mockResolvedValueOnce(Response.json(imported))
      .mockResolvedValueOnce(Response.json(imported));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getImportedGoogleCalendarEvent("user-1", imported.id)).resolves.toMatchObject({ allDay: true, recurring: true, endsAt: "2026-08-12" });
    await updateImportedGoogleCalendarEvent("user-1", imported.id, {
      etag: imported.etag, location: "", schedule: { startsAt: "2026-08-13", endsAt: "2026-08-14" }
    });
    expect(getGoogleCalendarAccessTokenMock).toHaveBeenCalledWith("user-1");
    const [url, request] = fetchMock.mock.calls[2];
    expect(String(url)).toContain("/calendars/primary/events/wedding_20260811?sendUpdates=none");
    expect(request).toMatchObject({ method: "PATCH", headers: { authorization: "Bearer token", "if-match": imported.etag } });
    expect(JSON.parse(request.body)).toEqual({ location: "", start: { date: "2026-08-13" }, end: { date: "2026-08-15" } });
  });

  it.each([
    [{ organizer: { self: false } }, 403],
    [{ locked: true }, 403],
    [{ extendedProperties: { private: { albarqueCalendarItemId: "local" } } }, 403],
    [{ etag: '"new-version"' }, 409],
  ])("rejects writes before PATCH when current event metadata is %j", async (metadata, status) => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ ...imported, ...metadata }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(updateImportedGoogleCalendarEvent("user-1", imported.id, { etag: imported.etag, title: "New title" })).rejects.toMatchObject({ status });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("lets Google deny a guest edit or reject a concurrent update", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const guestEvent = { ...imported, organizer: { self: false }, guestsCanModify: true };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(guestEvent))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json(guestEvent))
      .mockResolvedValueOnce(new Response(null, { status: 412 }));
    vi.stubGlobal("fetch", fetchMock);
    const edit = () => updateImportedGoogleCalendarEvent("user-1", imported.id, { etag: imported.etag, title: "New title" });
    await expect(edit()).rejects.toMatchObject({ status: 403 });
    await expect(edit()).rejects.toMatchObject({ status: 409 });
  });

  it("uses the legacy colour palette, then calendar colour, then neutral grey", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("eventLabelVersion=1")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (url.includes("calendarList/primary")) return new Response(JSON.stringify({ backgroundColor: "#0b8043" }), { status: 200 });
      if (url.includes("/calendars/primary?")) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes("/colors?")) return new Response(JSON.stringify({ event: { "8": { background: "#616161" } } }), { status: 200 });
      return new Response(JSON.stringify({ items: [
        { id: "legacy", summary: "Legacy", start: { dateTime: "2026-08-11T09:00:00.000Z" }, colorId: "8" },
        { id: "inherited", summary: "Inherited", start: { dateTime: "2026-08-11T10:00:00.000Z" } },
        { id: "neutral", summary: "Neutral", start: { dateTime: "2026-08-11T11:00:00.000Z" } }
      ] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await listGoogleCalendarEvents("user-1", "2026-08-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z");

    expect(result.events.map((event) => event.displayColor)).toEqual(["#616161", "#0b8043", "#0b8043"]);

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("eventLabelVersion=1")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (url.includes("/colors?") || url.includes("calendarList/primary") || url.includes("/calendars/primary?")) return new Response(null, { status: 500 });
      return new Response(JSON.stringify({ items: [{ id: "neutral", summary: "Neutral", start: { dateTime: "2026-08-11T11:00:00.000Z" } }] }), { status: 200 });
    });
    await expect(listGoogleCalendarEvents("user-1", "2026-08-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z")).resolves.toMatchObject({ events: [{ displayColor: "#5f6368" }] });
  });

  it("returns a reconnection requirement when an existing grant lacks calendar metadata scopes", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue(null);

    const result = await listGoogleCalendarEvents("user-1", "2026-08-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z");
    expect(result).toMatchObject({ connected: false, reauthRequired: true, events: [] });
    expect(result.eventColors).toHaveLength(24);
  });

  it("explicitly clears a previously synced description, reminder and deadline transparency", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({ data: { id: "event-1", title: "Meeting", kind: "event", starts_at: "2026-11-10T09:00:00Z", ends_at: "2026-11-10T10:00:00Z", notes: "", reminder_minutes: null, external_event_id: "google-1" }, error: null });
    createSupabaseAdminMock.mockReturnValue({ from: vi.fn(() => query) });
    const remote = { description: "Old notes", transparency: "transparent", reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] } };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      Object.assign(remote, JSON.parse(String(init?.body))); return Response.json({ id: "google-1" });
    });
    vi.stubGlobal("fetch", fetchMock);
    await syncAlbarqueCalendarItemToGoogle("user-1", "event-1");
    expect(remote).toMatchObject({ description: "", transparency: "opaque", reminders: { useDefault: false, overrides: [] } });
  });
  it("syncs the selected Google colour, reminder, location, and notes", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn()
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({
      data: {
        id: "event-1",
        title: "Planning session",
        starts_at: "2026-08-11T09:00:00.000Z",
        ends_at: "2026-08-11T10:00:00.000Z",
        all_day: false,
        location: "Studio",
        notes: "Bring the brief",
        color_id: "20",
        reminder_minutes: 30,
        external_event_id: "google-1"
      },
      error: null
    });
    createSupabaseAdminMock.mockReturnValue({ from: vi.fn(() => query) });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ id: "google-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncAlbarqueCalendarItemToGoogle("user-1", "event-1")).resolves.toEqual({ status: "synced" });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events/google-1",
      expect.objectContaining({ method: "PATCH" })
    );
    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(JSON.parse(String(requestInit?.body))).toMatchObject({
      summary: "Planning session",
      description: "Bring the brief",
      location: "Studio",
      colorId: "20",
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] }
    });
  });
  it.each([["Research meeting", "9", undefined], ["Research meeting", "3", "3"], ["Coffee with friends", "10", undefined], ["Unmatched xyz", "10", undefined]])("syncs automatic %s using the saved scheme without persisting it as manual", async (title, expectedColor, customColor) => {
    if (customColor) { const scheme = calendarSchemePreset("simple"); scheme.categories[0].colorId = customColor; loadCalendarSchemeMock.mockResolvedValue({ scheme }); }
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), update: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.update.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({ data: { id: "event-1", title, starts_at: "2026-10-16T10:00:00Z", ends_at: "2026-10-16T11:00:00Z", all_day: false, color_id: null, external_event_id: "google-1" }, error: null });
    createSupabaseAdminMock.mockReturnValue({ from: vi.fn(() => query) });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "google-1" })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(syncAlbarqueCalendarItemToGoogle("user-1", "event-1")).resolves.toEqual({ status: "synced" });
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)).colorId).toBe(expectedColor);
    expect(query.update).not.toHaveBeenCalled();
  });

  it("uses one stable remote event identity for concurrent creation and lost link responses", async () => {
    getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
    const remote = new Map<string, any>(); let failLink = true;
    const row = { id: "local-event", title: "Meeting", starts_at: "2026-11-04T09:00:00Z", ends_at: "2026-11-04T10:00:00Z", external_event_id: null };
    createSupabaseAdminMock.mockImplementation(() => ({ from() {
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { ...row }, error: null }) };
      q.update = () => { q.then = (resolve: any) => Promise.resolve({ error: failLink ? { message: "Link write lost" } : null }).then(resolve); return q; }; return q;
    } }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const id = String(input).split("/").at(-1)!;
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (remote.has(body.id)) return Response.json({}, { status: 409 });
        remote.set(body.id, body); return Response.json({ id: body.id });
      }
      if (init?.method === "PATCH") return Response.json({ id });
      return Response.json({ id, ...remote.get(id) });
    });
    vi.stubGlobal("fetch", fetchMock);
    await Promise.allSettled([syncAlbarqueCalendarItemToGoogle("owner", row.id), syncAlbarqueCalendarItemToGoogle("owner", row.id)]);
    failLink = false;
    await expect(syncAlbarqueCalendarItemToGoogle("owner", row.id)).resolves.toEqual({ status: "synced" });
    expect(remote.size).toBe(1);
    const created = [...remote.keys()][0]; expect(created).toMatch(/^[0-9a-v]{5,1024}$/);
    expect(fetchMock.mock.calls.filter(call => call[1]?.method === "POST").every(call => JSON.parse(String(call[1]?.body)).id === created)).toBe(true);
  });

});

it("loads all provider event and label pages", async () => {
  getGoogleCalendarAccessTokenMock.mockResolvedValue("token");
  vi.stubGlobal("fetch", vi.fn(async (value: string | URL) => {
    const url = new URL(value);
    if (!url.pathname.endsWith("/events")) return Response.json({});
    const second = url.searchParams.get("pageToken") === "next";
    if (url.searchParams.has("eventLabelVersion")) return Response.json({ items: [], ...(!second ? { nextPageToken: "next" } : {}) });
    return Response.json({ items: [{ id: second ? "second" : "first", summary: "Meeting", start: { dateTime: "2026-11-04T09:00:00Z" } }], ...(!second ? { nextPageToken: "next" } : {}) });
  }));
  const result = await listGoogleCalendarEvents("owner", "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z");
  expect(result.events.map(event => event.id)).toEqual(["first", "second"]);
});
