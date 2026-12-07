import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processEmailWorkExtractionJobsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-work-store", () => ({
  processEmailWorkExtractionJobs: processEmailWorkExtractionJobsMock
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;
const originalVercelCronSecret = process.env.CRON_SECRET;

describe("/api/cron/email-work", () => {
  beforeEach(() => {
    vi.resetModules();
    processEmailWorkExtractionJobsMock.mockReset().mockResolvedValue([{ jobId: "job-1", ok: true }]);
    process.env.ALBARQUE_CRON_SECRET = "secret";
    delete process.env.CRON_SECRET;
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.ALBARQUE_CRON_SECRET;
    } else {
      process.env.ALBARQUE_CRON_SECRET = originalCronSecret;
    }
    if (originalVercelCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalVercelCronSecret;
    }
  });

  it("rejects requests without the cron bearer secret", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-work"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processEmailWorkExtractionJobsMock).not.toHaveBeenCalled();
  });

  // Fallback-reachability regression coverage: the pre-consolidation parse
  // chain (Number(null) -> 0 -> clamp to 1) made the documented fallback of 5
  // unreachable; an absent limit processed a single job per run.
  it("uses the documented fallback of 5 when no limit is given", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-work", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ results: [{ jobId: "job-1", ok: true }] });
    expect(processEmailWorkExtractionJobsMock).toHaveBeenCalledWith(5);
  });

  it("uses the documented fallback for a blank limit parameter", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-work?limit=", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processEmailWorkExtractionJobsMock).toHaveBeenCalledWith(5);
  });

  it("floors and clamps an explicit limit", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-work?limit=99", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processEmailWorkExtractionJobsMock).toHaveBeenCalledWith(20);
  });

  it("reads the limit from the POST body", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-work", {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: JSON.stringify({ limit: 3 })
    }));

    expect(response.status).toBe(200);
    expect(processEmailWorkExtractionJobsMock).toHaveBeenCalledWith(3);
  });
});
