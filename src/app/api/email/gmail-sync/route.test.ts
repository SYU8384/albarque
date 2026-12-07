import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  connector: {
    gmail_last_sync_at: null as string | null,
    status: "configured",
    auth_method: "oauth"
  } as { gmail_last_sync_at: string | null; gmail_sync_retry_after?: string; status: string; auth_method: string } | null,
  syncGmailInboundForUser: vi.fn(),
  getGmailSyncHealth: vi.fn()
}));
const busy = vi.hoisted(() => class GmailSyncBusyError extends Error {});
const processConfiguredEmailTriageWorkersMock = vi.hoisted(() => vi.fn());
const afterCallbacks = vi.hoisted(() => [] as Array<() => void | Promise<void>>);

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (callback: () => void | Promise<void>) => afterCallbacks.push(callback)
  };
});

vi.mock("@/lib/server/gmail-inbound", () => ({
  syncGmailInboundForUser: mocks.syncGmailInboundForUser,
  GmailSyncBusyError: busy,
  getGmailSyncHealth: mocks.getGmailSyncHealth
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "user-1" }),
  authApiErrorResponse: () => undefined
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: mocks.connector, error: null })
          })
        })
      })
    })
  })
}));

vi.mock("@/lib/server/email-triage-worker-pools", () => ({
  processConfiguredEmailTriageWorkers: processConfiguredEmailTriageWorkersMock
}));

import { GET, POST } from "./route";

describe("POST /api/email/gmail-sync", () => {
  beforeEach(() => {
    mocks.connector = {
      gmail_last_sync_at: null,
      status: "configured",
      auth_method: "oauth"
    };
    mocks.syncGmailInboundForUser.mockReset().mockResolvedValue({
      userId: "user-1",
      bootstrap: true,
      inspected: 50,
      imported: 50,
      duplicates: 0,
      skipped: 0,
      errors: 0,
      reconciliation: { status: "in_progress", nextPageToken: "page-2" }
    });
    mocks.getGmailSyncHealth.mockReset().mockResolvedValue({
      status: "healthy",
      lastSuccessfulSyncAt: "2026-08-13T00:00:00.000Z"
    });
    processConfiguredEmailTriageWorkersMock.mockReset().mockResolvedValue([]);
    afterCallbacks.length = 0;
  });

  it("never prefers Push, because the local app polls Gmail", async () => {
    mocks.getGmailSyncHealth.mockResolvedValue({ status: "healthy" });
    const response = await GET(new NextRequest("http://localhost/api/email/gmail-sync"));
    await expect(response.json()).resolves.toMatchObject({ preferPush: false });
  });

  it.each([false, true])("enforces the persisted retry deadline (manual: %s)", async (force) => {
    const retryAt = new Date(Date.now() + 60_000).toISOString();
    mocks.connector = { ...mocks.connector!, gmail_sync_retry_after: retryAt };

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", {
      method: "POST",
      headers: force ? { "x-force-sync": "true" } : {}
    }));

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      throttled: true, retryAt, retryAfterMs: expect.any(Number)
    });
    expect(mocks.syncGmailInboundForUser).not.toHaveBeenCalled();
  });

  it("starts a forced 30-day rescan and returns its progress", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/email/gmail-sync", {
        method: "POST",
        headers: { "x-force-sync": "true", "x-gmail-rescan": "true" }
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      reconciliation: { status: "in_progress", nextPageToken: "page-2" }
    });
    expect(mocks.syncGmailInboundForUser).toHaveBeenCalledWith("user-1", expect.objectContaining({
      rescan: true,
      onTriageJobEnqueued: expect.any(Function)
    }));
  });

  it("runs a forced incremental sync when no rescan is requested", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/email/gmail-sync", {
        method: "POST",
        headers: { "x-force-sync": "true" }
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.syncGmailInboundForUser).toHaveBeenCalledWith("user-1", expect.objectContaining({
      rescan: false,
      onTriageJobEnqueued: expect.any(Function)
    }));
  });

  it("kicks the configured worker after a fallback sync enqueues triage work", async () => {
    mocks.syncGmailInboundForUser.mockImplementation(async (_userId: string, options: {
      onTriageJobEnqueued?: (job: { userId: string; messageId: string }) => void;
    }) => {
      options.onTriageJobEnqueued?.({ userId: "user-1", messageId: "gmail-message-1" });
      return {
        userId: "user-1",
        bootstrap: false,
        inspected: 1,
        imported: 1,
        duplicates: 0,
        skipped: 0,
        errors: 0
      };
    });

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(200);
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]?.();
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
  });

  it("keeps a successful sync successful when the post-sync worker kick fails", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.syncGmailInboundForUser.mockImplementation(async (_userId: string, options: {
      onTriageJobEnqueued?: (job: { userId: string; messageId: string }) => void;
    }) => {
      options.onTriageJobEnqueued?.({ userId: "user-1", messageId: "gmail-message-1" });
      return {
        userId: "user-1",
        bootstrap: false,
        inspected: 1,
        imported: 1,
        duplicates: 0,
        skipped: 0,
        errors: 0
      };
    });
    processConfiguredEmailTriageWorkersMock.mockRejectedValue(new Error("worker unavailable"));

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(200);
    await afterCallbacks[0]?.();
    expect(consoleErrorSpy).toHaveBeenCalledWith("[gmail-sync] post-sync triage worker kick failed", expect.objectContaining({
      errorName: "Error",
      message: "worker unavailable"
    }));
    consoleErrorSpy.mockRestore();
  });

  it("returns the reconnect-required result instead of hiding an expired authorization", async () => {
    mocks.syncGmailInboundForUser.mockResolvedValue({
      userId: "user-1",
      bootstrap: false,
      inspected: 0,
      imported: 0,
      duplicates: 0,
      skipped: 0,
      errors: 0,
      reason: "reauth_required"
    });

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ reason: "reauth_required" });
    expect(afterCallbacks).toHaveLength(0);
  });

  it("returns actionable reauthorization health for a stalled Gmail mailbox", async () => {
    mocks.getGmailSyncHealth.mockResolvedValue({
      status: "reauth_required",
      lastSuccessfulSyncAt: "2026-08-12T05:04:58.784Z",
      lastAttemptAt: "2026-08-12T06:20:21.899Z",
      errorCode: "gmail_oauth_read_scope_reauth_required"
    });

    const response = await GET(new NextRequest("http://localhost/api/email/gmail-sync"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: "reauth_required" });
  });

  it("returns a missing Inbox route result for a configured Gmail connector", async () => {
    mocks.syncGmailInboundForUser.mockResolvedValue({
      userId: "user-1",
      bootstrap: false,
      inspected: 0,
      imported: 0,
      duplicates: 0,
      skipped: 0,
      errors: 0,
      reason: "no_route"
    });

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ reason: "no_route" });
  });

  it("reports a sync failure to the Inbox client", async () => {
    mocks.syncGmailInboundForUser.mockRejectedValue(new Error("Gmail API unavailable"));

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Gmail sync failed." });
    expect(afterCallbacks).toHaveLength(0);
  });

  it("reports an in-progress sync without starting another one", async () => {
    mocks.syncGmailInboundForUser.mockRejectedValue(new busy());
    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({ busy: true, retryAfterMs: 15_000 });
    expect(afterCallbacks).toHaveLength(0);
  });

  it("rejects a missing Gmail OAuth route before it attempts a sync", async () => {
    mocks.connector = null;

    const response = await POST(new NextRequest("http://localhost/api/email/gmail-sync", { method: "POST" }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "no_credential" });
    expect(mocks.syncGmailInboundForUser).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(0);
  });
});
