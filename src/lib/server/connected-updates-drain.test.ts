// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ updates: vi.fn(), assessments: vi.fn(), publications: vi.fn(), discovery: vi.fn(), separateDiscovery: vi.fn(), notifications: vi.fn(), calendar: vi.fn() }));
vi.mock("./connected-updates", () => ({ processConnectedUpdates: m.updates, processConnectedAssessments: m.assessments, processDueConnectedPublications: m.publications }));
vi.mock("./connected-updates-discovery", () => ({ processConnectedDiscovery: m.discovery, separateConnectedUpdatesDiscovery: m.separateDiscovery }));
vi.mock("./updates-notifications", () => ({ processUpdateNotifications: m.notifications }));
vi.mock("./updates-calendar-reconciliation", () => ({ processCalendarReviews: m.calendar }));
import { ConnectedUpdatesScopeDisabled, drainConnectedUpdates, drainConnectedUpdatesCalendar, runConnectedUpdates } from "./connected-updates-drain";

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.separateDiscovery.mockReturnValue(false);
  m.updates.mockResolvedValue({ mode: "on", processed: 2 }); m.notifications.mockResolvedValue({ processed: 3 });
  m.calendar.mockResolvedValue({ mode: "on", scanned: false, processed: 1 });
});
const assessmentOn = { ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT: "true" };
const fastOn = { ...assessmentOn, ALBARQUE_CONNECTED_UPDATES_FAST_WORKERS: "true" };

describe("runConnectedUpdates", () => {
  it("default scope runs the all-in-one worker and notifications when no separate worker is enabled", async () => {
    expect(await runConnectedUpdates(null, {}, {})).toEqual({ updates: { mode: "on", processed: 2 }, notifications: { processed: 3 } });
    expect(m.updates).toHaveBeenCalledExactlyOnceWith(undefined, true, true);
    expect(m.notifications).toHaveBeenCalledExactlyOnceWith();
  });

  it("default scope leaves assessment and discovery to their separate workers", async () => {
    m.separateDiscovery.mockReturnValue(true);
    await runConnectedUpdates(null, {}, assessmentOn);
    expect(m.updates).toHaveBeenCalledExactlyOnceWith(undefined, false, false);
  });

  it("default scope does nothing but the bare pass when fast workers own delivery", async () => {
    m.separateDiscovery.mockReturnValue(true);
    expect(await runConnectedUpdates(null, {}, fastOn)).toEqual({ updates: { mode: "on", processed: 2 }, notifications: undefined });
    expect(m.updates).toHaveBeenCalledExactlyOnceWith(undefined, false, false, false);
    expect(m.notifications).not.toHaveBeenCalled();
  });

  it("calendar scope runs before any flag is read", async () => {
    expect(await runConnectedUpdates("calendar", {}, fastOn)).toEqual({ calendar: { mode: "on", scanned: false, processed: 1 } });
    expect(m.separateDiscovery).not.toHaveBeenCalled();
  });

  it("refuses a separate worker scope whose flag is off", async () => {
    for (const scope of ["publication", "notifications", "discovery", "assessment"]) {
      await expect(runConnectedUpdates(scope, {}, {})).rejects.toBeInstanceOf(ConnectedUpdatesScopeDisabled);
    }
    expect(m.publications).not.toHaveBeenCalled(); expect(m.discovery).not.toHaveBeenCalled(); expect(m.assessments).not.toHaveBeenCalled();
  });

  it("runs separate delivery scopes only with fast workers", async () => {
    m.separateDiscovery.mockReturnValue(true); m.publications.mockResolvedValue({ published: 1 });
    expect(await runConnectedUpdates("publication", {}, fastOn)).toEqual({ publication: { published: 1 } });
    await runConnectedUpdates("notifications", {}, fastOn);
    expect(m.notifications).toHaveBeenCalledExactlyOnceWith(undefined, true);
  });

  it("passes the stop signal and clamped capacity to fast assessment", async () => {
    m.separateDiscovery.mockReturnValue(true); m.assessments.mockResolvedValue({ processed: 0 });
    const signal = new AbortController().signal;
    await runConnectedUpdates("assessment", { signal, sampleQueue: true }, { ...fastOn, ALBARQUE_UPDATES_NORMAL_SLOTS: "99", ALBARQUE_UPDATES_BACKFILL_SLOTS: "nope" });
    expect(m.assessments).toHaveBeenCalledExactlyOnceWith(signal, undefined, true, { normal: 36, backfill: 2, sampleQueue: true });
    m.assessments.mockClear(); m.separateDiscovery.mockReturnValue(false);
    await runConnectedUpdates("assessment", { signal }, assessmentOn);
    expect(m.assessments).toHaveBeenCalledExactlyOnceWith(signal, undefined, false);
  });
});

describe("host drains", () => {
  it("counts updates and notifications for the default scope", async () => {
    expect(await drainConnectedUpdates()).toEqual({ processed: 5 });
  });
  it("counts zero when a pass reports no numbers", async () => {
    m.updates.mockResolvedValue({ mode: "off" }); m.notifications.mockResolvedValue(undefined);
    expect(await drainConnectedUpdates()).toEqual({ processed: 0 });
  });
  it("treats calendar review switched off as idle, not as a failure", async () => {
    m.calendar.mockResolvedValue({ mode: "off", scanned: false, processed: 0 });
    expect(await drainConnectedUpdatesCalendar()).toEqual({ processed: 0 });
  });
  it("lets a real failure surface so the heartbeat records it", async () => {
    m.updates.mockRejectedValue(new Error("CONNECTED_UPDATES_UNAVAILABLE"));
    await expect(drainConnectedUpdates()).rejects.toThrow("CONNECTED_UPDATES_UNAVAILABLE");
  });
});
