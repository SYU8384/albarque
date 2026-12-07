import { afterEach, describe, expect, it, vi } from "vitest";

const { accessToken } = vi.hoisted(() => ({ accessToken: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "calendar-owner" }),
  authApiErrorResponse: () => null
}));
vi.mock("@/lib/server/calendar-connector", () => ({
  getGoogleCalendarAccessToken: accessToken
}));

import { GET, PATCH } from "./route";

const url = "https://albarque.test/api/calendar/google?eventId=event-1";
const event = {
  id: "event-1", etag: '"version"', guestsCanModify: true,
  start: { dateTime: "2026-11-07T09:00:00+09:00", timeZone: "Asia/Tokyo" },
  end: { dateTime: "2026-11-07T10:00:00+09:00", timeZone: "Asia/Tokyo" },
  description: "Original notes"
};

function edit(body: unknown) {
  return PATCH(new Request(url, { method: "PATCH", body: JSON.stringify(body) }));
}

describe("Google Calendar event edit route", () => {
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it("loads the editor and updates timed fields with the authenticated connection", async () => {
    accessToken.mockResolvedValue("calendar-token");
    const google = vi.fn()
      .mockResolvedValueOnce(Response.json(event))
      .mockResolvedValueOnce(Response.json(event))
      .mockResolvedValueOnce(Response.json(event));
    vi.stubGlobal("fetch", google);
    const detail = await GET(new Request(url));
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect(await detail.json()).toMatchObject({ etag: event.etag, notes: "Original notes", allDay: false });

    const response = await edit({
      etag: event.etag, notes: "", attendees: [], sendUpdates: "all",
      schedule: { startsAt: "2026-11-07T01:00:00.000Z", endsAt: "2026-11-07T02:00:00.000Z" }
    });
    expect(response.status).toBe(200);
    expect(accessToken.mock.calls).toEqual([["calendar-owner"], ["calendar-owner"]]);
    const [target, request] = google.mock.calls[2];
    expect(String(target)).toContain("sendUpdates=none");
    expect(JSON.parse(request.body)).toEqual({
      description: "",
      start: { dateTime: "2026-11-07T01:00:00.000Z", timeZone: "Asia/Tokyo" },
      end: { dateTime: "2026-11-07T02:00:00.000Z", timeZone: "Asia/Tokyo" }
    });
  });

  it("rejects wildcard versions and surfaces permission changes", async () => {
    expect((await edit({ etag: "*", title: "Changed" })).status).toBe(400);
    expect(accessToken).not.toHaveBeenCalled();

    accessToken.mockResolvedValue("calendar-token");
    const google = vi.fn()
      .mockResolvedValueOnce(Response.json(event))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", google);
    expect((await edit({ etag: event.etag, title: "Changed" })).status).toBe(403);
  });
});
