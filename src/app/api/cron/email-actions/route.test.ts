import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processEmailActionJobsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-action-jobs", () => ({
  processEmailActionJobs: processEmailActionJobsMock
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;
const originalVercelCronSecret = process.env.CRON_SECRET;

describe("/api/cron/email-actions", () => {
  beforeEach(() => {
    vi.resetModules();
    processEmailActionJobsMock.mockReset().mockResolvedValue({ processed: 1, results: [{ jobId: "job-1", ok: true }] });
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
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-actions", { method: "POST" }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processEmailActionJobsMock).not.toHaveBeenCalled();
  });

  // Fallback-reachability regression coverage: the pre-consolidation parse
  // chain (Number(null) -> 0 -> clamp to 1) made the documented fallback of
  // 10 unreachable; an absent limit processed a single job per run.
  it("uses the documented fallback of 10 when no limit is given", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-actions", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ processed: 1, results: [{ jobId: "job-1", ok: true }] });
    expect(processEmailActionJobsMock).toHaveBeenCalledWith(10);
  });

  it("uses the documented fallback for a blank limit parameter", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-actions?limit=", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processEmailActionJobsMock).toHaveBeenCalledWith(10);
  });

  it("floors and clamps an explicit limit", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-actions?limit=99", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processEmailActionJobsMock).toHaveBeenCalledWith(50);
  });

  it("reads the limit from the POST body", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-actions", {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: JSON.stringify({ limit: 4 })
    }));

    expect(response.status).toBe(200);
    expect(processEmailActionJobsMock).toHaveBeenCalledWith(4);
  });
});
