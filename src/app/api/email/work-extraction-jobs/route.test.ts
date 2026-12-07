import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processEmailWorkExtractionJobsMock = vi.hoisted(() => vi.fn());
const getEmailWorkExtractionOperatorMetricsMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-work-store", () => ({
  processEmailWorkExtractionJobs: processEmailWorkExtractionJobsMock,
  getEmailWorkExtractionOperatorMetrics: getEmailWorkExtractionOperatorMetricsMock,
  emailWorkApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "AuthRequiredError") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

class AuthRequiredError extends Error {
  constructor() {
    super("Authentication required.");
    this.name = "AuthRequiredError";
  }
}

describe("/api/email/work-extraction-jobs", () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.ALBARQUE_INTERNAL_JOB_TOKEN;
    processEmailWorkExtractionJobsMock.mockReset().mockResolvedValue([{ jobId: "job-1", ok: true, packetId: "packet-1" }]);
    getEmailWorkExtractionOperatorMetricsMock.mockReset().mockResolvedValue({
      since: "2026-06-20T00:00:00.000Z",
      extractionVersion: 2,
      jobs: { total: 1, pending: 1, running: 0, succeeded: 0, failed: 0, staleRunning: [], recentFailures: [] }
    });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("returns extraction metrics for the signed-in owner", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/work-extraction-jobs?since=2026-06-20T00:00:00.000Z"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      metrics: expect.objectContaining({ extractionVersion: 2 })
    });
    expect(requireAuthenticatedUserMock).toHaveBeenCalled();
    expect(getEmailWorkExtractionOperatorMetricsMock).toHaveBeenCalledWith({ since: "2026-06-20T00:00:00.000Z" });
  });

  it("allows internal-token metrics access without a session", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/work-extraction-jobs", {
      headers: { "x-albarque-job-token": "internal" }
    }));

    expect(response.status).toBe(200);
    expect(requireAuthenticatedUserMock).not.toHaveBeenCalled();
  });

  it("rejects invalid metrics since values", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/work-extraction-jobs?since=nope"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid since. Use an ISO-8601 date or timestamp." });
  });

  it("returns 401 when metrics caller is not signed in", async () => {
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/work-extraction-jobs"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
  });

  it("processes jobs for internal token POST requests and passes message filters", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/work-extraction-jobs", {
      method: "POST",
      headers: { "x-albarque-job-token": "internal", "content-type": "application/json" },
      body: JSON.stringify({ limit: 30, messageId: "message-1" })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ results: [{ jobId: "job-1", ok: true, packetId: "packet-1" }] });
    expect(processEmailWorkExtractionJobsMock).toHaveBeenCalledWith(20, undefined, { messageId: "message-1" });
  });
});
