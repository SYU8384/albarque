import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const reconcileLinkedGoogleTasksMock = vi.hoisted(() => vi.fn());
const processCalendarDeleteOutboxMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/task-integrations", () => ({
  reconcileLinkedGoogleTasks: reconcileLinkedGoogleTasksMock,
  processCalendarDeleteOutbox: processCalendarDeleteOutboxMock
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;

describe("/api/cron/google-tasks-reconcile", () => {
  beforeEach(() => {
    vi.resetModules();
    reconcileLinkedGoogleTasksMock.mockReset().mockResolvedValue({ processed: 0, results: [] });
    processCalendarDeleteOutboxMock.mockReset().mockResolvedValue({ processed: 0, results: [] });
    process.env.ALBARQUE_CRON_SECRET = "secret";
  });

  afterEach(() => {
    if (originalCronSecret == null) delete process.env.ALBARQUE_CRON_SECRET;
    else process.env.ALBARQUE_CRON_SECRET = originalCronSecret;
  });

  function request(authorization?: string, query = "") {
    return new NextRequest(`http://localhost/api/cron/google-tasks-reconcile${query}`, {
      headers: authorization ? { authorization } : {}
    });
  }

  it("rejects unauthenticated calls", async () => {
    const { GET } = await import("./route");
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(reconcileLinkedGoogleTasksMock).not.toHaveBeenCalled();
  });

  it("runs reconcile and the calendar delete outbox for the authenticated caller", async () => {
    const { GET } = await import("./route");
    const response = await GET(request("Bearer secret", "?limit=5000"));
    expect(response.status).toBe(200);
    expect(reconcileLinkedGoogleTasksMock).toHaveBeenCalledWith(100);
    expect(processCalendarDeleteOutboxMock).toHaveBeenCalledWith(100);
    const body = await response.json();
    expect(body).toEqual({ reconcile: { processed: 0, results: [] }, calendarDeletes: { processed: 0, results: [] } });
  });

  // Fallback-reachability regression coverage: a blank ?limit= previously
  // parsed as Number("") = 0 and clamped to 1; it now uses the documented
  // fallback of 50.
  it("uses the documented fallback of 50 for a blank limit parameter", async () => {
    const { GET } = await import("./route");
    const response = await GET(request("Bearer secret", "?limit="));
    expect(response.status).toBe(200);
    expect(reconcileLinkedGoogleTasksMock).toHaveBeenCalledWith(50);
    expect(processCalendarDeleteOutboxMock).toHaveBeenCalledWith(50);
  });
});
