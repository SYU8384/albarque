import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const syncPendingGmailInboundMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/gmail-inbound", () => ({
  syncPendingGmailInbound: syncPendingGmailInboundMock
}));

describe("GET /api/cron/gmail-sync", () => {
  beforeEach(() => {
    vi.resetModules();
    syncPendingGmailInboundMock.mockReset().mockResolvedValue([]);
    process.env.ALBARQUE_CRON_SECRET = "secret-token";
    delete process.env.CRON_SECRET;
    (process.env as Record<string, string>).NODE_ENV = "test";
  });

  it("drains only durable pending Gmail notifications when the bearer token matches", async () => {
    const { GET } = await import("./route");
    syncPendingGmailInboundMock.mockResolvedValue([
      { userId: "u1", bootstrap: false, inspected: 1, imported: 1, duplicates: 0, errors: 0 }
    ]);

    const response = await GET(
      new NextRequest("http://localhost/api/cron/gmail-sync", {
        headers: { authorization: "Bearer secret-token" }
      })
    );

    expect(response.status).toBe(200);
    expect(syncPendingGmailInboundMock).toHaveBeenCalledWith({ maxMessages: undefined });
    await expect(response.json()).resolves.toEqual({
      results: [{ userId: "u1", bootstrap: false, inspected: 1, imported: 1, duplicates: 0, errors: 0 }]
    });
  });

  it("rejects requests without a valid bearer token", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/gmail-sync"));

    expect(response.status).toBe(401);
    expect(syncPendingGmailInboundMock).not.toHaveBeenCalled();
  });

  it("rejects when in production without any configured secret", async () => {
    const { GET } = await import("./route");
    const savedOpen = process.env.ALBARQUE_CRON_SECRET;
    const savedCron = process.env.CRON_SECRET;
    const savedNodeEnv = (process.env as Record<string, string | undefined>).NODE_ENV;
    delete process.env.ALBARQUE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    (process.env as Record<string, string>).NODE_ENV = "production";
    vi.resetModules();

    try {
      const { GET: prodGet } = await import("./route");
      const response = await prodGet(new NextRequest("http://localhost/api/cron/gmail-sync"));
      expect(response.status).toBe(500);
    } finally {
      process.env.ALBARQUE_CRON_SECRET = savedOpen;
      process.env.CRON_SECRET = savedCron;
      (process.env as Record<string, string>).NODE_ENV = savedNodeEnv ?? "test";
      vi.resetModules();
    }
    void GET;
  });
});
