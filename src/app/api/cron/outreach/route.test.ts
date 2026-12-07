import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  processActiveRuns: vi.fn(),
  availability: vi.fn(),
}));

vi.mock("@/lib/server/opportunity-scout-worker", () => ({
  processActiveOpportunityScoutRuns: mocks.processActiveRuns,
}));

vi.mock("@/lib/server/opportunity-scout-access", () => ({
  getOpportunityScoutAvailability: mocks.availability,
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;

describe("/api/cron/outreach", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.processActiveRuns.mockReset().mockResolvedValue([{ runId: "run-1", processed: 2 }]);
    mocks.availability.mockReset().mockResolvedValue({ ready: true, status: "ready" });
    process.env.ALBARQUE_CRON_SECRET = "secret";
  });

  afterEach(() => restore("ALBARQUE_CRON_SECRET", originalCronSecret));

  it("rejects a request without the cron secret", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/outreach", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(mocks.processActiveRuns).not.toHaveBeenCalled();
  });

  it("fails closed when shared Scout dependencies are unavailable", async () => {
    mocks.availability.mockResolvedValueOnce({ ready: false, status: "preparing", message: "Opportunity Scout is preparing research. Try again shortly." });
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/outreach", {
      headers: { authorization: "Bearer secret" },
    }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ status: "preparing" });
    expect(mocks.processActiveRuns).not.toHaveBeenCalled();
  });

  it("processes authorized work with a clamped limit", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/outreach?limit=99", {
      headers: { authorization: "Bearer secret" },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ results: [{ runId: "run-1", processed: 2 }] });
    expect(mocks.processActiveRuns).toHaveBeenCalledWith(20);
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
