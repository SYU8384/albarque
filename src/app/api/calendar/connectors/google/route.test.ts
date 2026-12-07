import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const connectorMocks = vi.hoisted(() => ({
  getCalendarConnectorStatus: vi.fn(),
  setGoogleCalendarProposalEventSync: vi.fn(),
  disconnectGoogleCalendar: vi.fn()
}));

vi.mock("@/lib/server/calendar-connector", () => connectorMocks);
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn(async () => ({ id: "user-1" })),
  authApiErrorResponse: vi.fn(() => null)
}));

import { GET, PATCH } from "./route";

describe("calendar connector status route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectorMocks.getCalendarConnectorStatus.mockResolvedValue({
      connected: false,
      reauthRequired: false,
      proposalEventSyncEnabled: true
    });
  });

  it("returns the proposal sync preference with the connector status", async () => {
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      connected: false,
      reauthRequired: false,
      proposalEventSyncEnabled: true
    });
  });

  it("persists an explicit proposal-only sync preference", async () => {
    connectorMocks.setGoogleCalendarProposalEventSync.mockResolvedValue({
      connected: true,
      email: "calendar@example.com",
      reauthRequired: false,
      proposalEventSyncEnabled: false
    });

    const response = await PATCH(new NextRequest("http://localhost/api/calendar/connectors/google", {
      method: "PATCH",
      body: JSON.stringify({ proposalEventSyncEnabled: false })
    }));

    expect(connectorMocks.setGoogleCalendarProposalEventSync).toHaveBeenCalledWith("user-1", false);
    await expect(response.json()).resolves.toMatchObject({
      connected: true,
      proposalEventSyncEnabled: false
    });
  });

  it("rejects a missing proposal sync preference", async () => {
    const response = await PATCH(new NextRequest("http://localhost/api/calendar/connectors/google", {
      method: "PATCH",
      body: JSON.stringify({})
    }));

    expect(response.status).toBe(400);
  });
});
