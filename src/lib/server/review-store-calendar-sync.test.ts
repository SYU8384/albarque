import { afterEach, describe, expect, it, vi } from "vitest";

const connectorMocks = vi.hoisted(() => ({
  getCalendarConnectorStatus: vi.fn()
}));
const calendarMocks = vi.hoisted(() => ({
  syncAlbarqueCalendarItemToGoogle: vi.fn()
}));

vi.mock("./calendar-connector", () => connectorMocks);
vi.mock("./google-calendar", () => calendarMocks);

import { syncApprovedProposalCalendarItems } from "./review-store";

const calendarRef = {
  objectType: "calendar_item" as const,
  objectId: "calendar-1",
  mutationId: "proposal-1",
  kind: "create_calendar_item" as const,
  operation: "insert" as const,
  table: "workspace_calendar_items",
  sourceRelation: "origin" as const
};

describe("approved proposal calendar sync", () => {
  afterEach(() => vi.clearAllMocks());

  it("keeps approved proposal events local when disconnected", async () => {
    connectorMocks.getCalendarConnectorStatus.mockResolvedValue({
      connected: false,
      reauthRequired: false,
      proposalEventSyncEnabled: true
    });

    await expect(syncApprovedProposalCalendarItems("user-1", [calendarRef])).resolves.toEqual([
      { calendarItemId: "calendar-1", status: "not_connected" }
    ]);
    expect(calendarMocks.syncAlbarqueCalendarItemToGoogle).not.toHaveBeenCalled();
  });

  it("honors the proposal-only sync setting without changing direct Work behavior", async () => {
    connectorMocks.getCalendarConnectorStatus.mockResolvedValue({
      connected: true,
      reauthRequired: false,
      proposalEventSyncEnabled: false
    });

    await expect(syncApprovedProposalCalendarItems("user-1", [calendarRef])).resolves.toEqual([
      { calendarItemId: "calendar-1", status: "disabled" }
    ]);
    expect(calendarMocks.syncAlbarqueCalendarItemToGoogle).not.toHaveBeenCalled();
  });

  it("returns a failure outcome without undoing the local approval", async () => {
    connectorMocks.getCalendarConnectorStatus.mockResolvedValue({
      connected: true,
      reauthRequired: false,
      proposalEventSyncEnabled: true
    });
    calendarMocks.syncAlbarqueCalendarItemToGoogle.mockRejectedValue(new Error("Google unavailable"));

    await expect(syncApprovedProposalCalendarItems("user-1", [calendarRef])).resolves.toEqual([
      { calendarItemId: "calendar-1", status: "failed", error: "Google unavailable" }
    ]);
  });

  it("syncs approved proposal events when connected and enabled", async () => {
    connectorMocks.getCalendarConnectorStatus.mockResolvedValue({
      connected: true,
      reauthRequired: false,
      proposalEventSyncEnabled: true
    });
    calendarMocks.syncAlbarqueCalendarItemToGoogle.mockResolvedValue({ status: "synced" });

    await expect(syncApprovedProposalCalendarItems("user-1", [calendarRef])).resolves.toEqual([
      { calendarItemId: "calendar-1", status: "synced" }
    ]);
  });
});
