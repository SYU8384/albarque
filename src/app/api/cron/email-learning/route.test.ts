import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processSentEmailLearningJobsMock = vi.hoisted(() => vi.fn());
const progressPendingGmailSentLearningBackfillsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-learning", () => ({
  processSentEmailLearningJobs: processSentEmailLearningJobsMock
}));
vi.mock("@/lib/server/gmail-inbound", () => ({
  progressPendingGmailSentLearningBackfills: progressPendingGmailSentLearningBackfillsMock
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;
const originalVercelCronSecret = process.env.CRON_SECRET;
const originalInternalJobToken = process.env.ALBARQUE_INTERNAL_JOB_TOKEN;

describe("/api/cron/email-learning", () => {
  beforeEach(() => {
    vi.resetModules();
    processSentEmailLearningJobsMock.mockReset().mockResolvedValue([{ jobId: "job-1", ok: true }]);
    progressPendingGmailSentLearningBackfillsMock.mockReset().mockResolvedValue([]);
    process.env.ALBARQUE_CRON_SECRET = "secret";
    delete process.env.CRON_SECRET;
    delete process.env.ALBARQUE_INTERNAL_JOB_TOKEN;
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
    if (originalInternalJobToken === undefined) {
      delete process.env.ALBARQUE_INTERNAL_JOB_TOKEN;
    } else {
      process.env.ALBARQUE_INTERNAL_JOB_TOKEN = originalInternalJobToken;
    }
  });

  it("rejects requests without the cron bearer secret", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-learning"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processSentEmailLearningJobsMock).not.toHaveBeenCalled();
    expect(progressPendingGmailSentLearningBackfillsMock).not.toHaveBeenCalled();
  });

  it("uses the documented fallback of 5 when no limit is given", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-learning", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ backfills: [], results: [{ jobId: "job-1", ok: true }] });
    expect(processSentEmailLearningJobsMock).toHaveBeenCalledWith(5);
    expect(progressPendingGmailSentLearningBackfillsMock).toHaveBeenCalledWith(5);
  });

  // Fallback-reachability regression coverage: a blank ?limit= previously
  // parsed as Number("") = 0 and clamped to 1; it now uses the documented
  // fallback of 5.
  it("uses the documented fallback for a blank limit parameter", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-learning?limit=", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processSentEmailLearningJobsMock).toHaveBeenCalledWith(5);
    expect(progressPendingGmailSentLearningBackfillsMock).toHaveBeenCalledWith(5);
  });

  it("floors and clamps an explicit limit", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-learning?limit=99", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processSentEmailLearningJobsMock).toHaveBeenCalledWith(20);
  });

  it("accepts the internal job token", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal-token";
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-learning?limit=2", {
      headers: { "x-albarque-job-token": "internal-token" }
    }));

    expect(response.status).toBe(200);
    expect(processSentEmailLearningJobsMock).toHaveBeenCalledWith(2);
  });
});
