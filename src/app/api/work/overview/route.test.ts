import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const getWorkOverviewMock = vi.hoisted(() => vi.fn());
const claimUserTaskReconcileMock = vi.hoisted(() => vi.fn());
const reconcileLinkedGoogleTasksMock = vi.hoisted(() => vi.fn());
const processCalendarDeleteOutboxMock = vi.hoisted(() => vi.fn());
const afterCallbacks = vi.hoisted(() => [] as Array<() => Promise<void>>);

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (callback: () => Promise<void>) => {
      afterCallbacks.push(callback);
    }
  };
});

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "AuthRequiredError") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/workspace-domain-store", () => ({
  getWorkOverview: getWorkOverviewMock
}));

vi.mock("@/lib/server/task-reconcile-throttle", () => ({
  claimUserTaskReconcile: claimUserTaskReconcileMock
}));

vi.mock("@/lib/server/task-integrations", () => ({
  reconcileLinkedGoogleTasks: reconcileLinkedGoogleTasksMock,
  processCalendarDeleteOutbox: processCalendarDeleteOutboxMock
}));

describe("/api/work/overview", () => {
  beforeEach(() => {
    afterCallbacks.length = 0;
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
    getWorkOverviewMock.mockReset().mockResolvedValue({ tasks: [] });
    claimUserTaskReconcileMock.mockReset().mockResolvedValue(true);
    reconcileLinkedGoogleTasksMock.mockReset().mockResolvedValue({ reconciled: 0, results: [] });
    processCalendarDeleteOutboxMock.mockReset().mockResolvedValue({ processed: 0, results: [] });
  });

  it("returns the overview immediately and reconciles in after() when the throttle claims", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ overview: { tasks: [] } });
    expect(afterCallbacks).toHaveLength(1);
    expect(reconcileLinkedGoogleTasksMock).not.toHaveBeenCalled();

    await afterCallbacks[0]!();
    expect(claimUserTaskReconcileMock).toHaveBeenCalledWith("user-1");
    expect(reconcileLinkedGoogleTasksMock).toHaveBeenCalledWith(25, "user-1");
    expect(processCalendarDeleteOutboxMock).toHaveBeenCalledWith(25, "user-1");
  });

  it("skips the reconcile when the throttle declines", async () => {
    claimUserTaskReconcileMock.mockResolvedValue(false);
    const { GET } = await import("./route");
    await GET(new NextRequest("http://localhost"));
    await afterCallbacks[0]!();

    expect(reconcileLinkedGoogleTasksMock).not.toHaveBeenCalled();
    expect(processCalendarDeleteOutboxMock).not.toHaveBeenCalled();
  });

  it("keeps the response green when the reconcile fails", async () => {
    claimUserTaskReconcileMock.mockRejectedValue(new Error("db down"));
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(afterCallbacks[0]!()).resolves.toBeUndefined();
  });
});
