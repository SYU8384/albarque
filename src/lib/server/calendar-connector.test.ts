import { beforeEach, describe, expect, it, vi } from "vitest";

const createSupabaseAdminMock = vi.hoisted(() => vi.fn());

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: createSupabaseAdminMock
}));

import { getCalendarConnectorStatus, GOOGLE_CALENDAR_SCOPE } from "./calendar-connector";

describe("Google Calendar connector scopes", () => {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    createSupabaseAdminMock.mockReturnValue({ from: vi.fn(() => query) });
  });

  it("requests event access plus the read-only metadata scopes needed for colour resolution", () => {
    expect(GOOGLE_CALENDAR_SCOPE.split(" ")).toEqual(expect.arrayContaining([
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.calendars.readonly",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly"
    ]));
  });

  it("requires reconnection when an existing grant is missing metadata scopes", async () => {
    query.maybeSingle.mockResolvedValue({
      data: {
        oauth_granted_email: "calendar@example.com",
        oauth_scopes: "https://www.googleapis.com/auth/calendar.events",
        status: "configured",
        proposal_event_sync_enabled: true
      },
      error: null
    });

    await expect(getCalendarConnectorStatus("user-1")).resolves.toEqual({
      connected: true,
      email: "calendar@example.com",
      reauthRequired: true,
      proposalEventSyncEnabled: true
    });
  });

  it("keeps a connector active when all required scopes are present", async () => {
    query.maybeSingle.mockResolvedValue({
      data: {
        oauth_granted_email: "calendar@example.com",
        oauth_scopes: GOOGLE_CALENDAR_SCOPE,
        status: "configured",
        proposal_event_sync_enabled: false
      },
      error: null
    });

    await expect(getCalendarConnectorStatus("user-1")).resolves.toEqual({
      connected: true,
      email: "calendar@example.com",
      reauthRequired: false,
      proposalEventSyncEnabled: false
    });
  });
});
