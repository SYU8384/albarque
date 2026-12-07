import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processConfiguredEmailTriageWorkersMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyJobsMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyCompileJobsMock = vi.hoisted(() => vi.fn());
const processEmailTriageRuleJobsMock = vi.hoisted(() => vi.fn());
const getEmailTriageWorkerHealthMock = vi.hoisted(() => vi.fn());
const getEmailTriageOperatorMetricsMock = vi.hoisted(() => vi.fn());
const getEmailTriageRuntimeSettingsMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage", () => ({
  processEmailTriageRuleJobs: processEmailTriageRuleJobsMock,
  getEmailTriageOperatorMetrics: getEmailTriageOperatorMetricsMock,
  getEmailTriageWorkerHealth: getEmailTriageWorkerHealthMock
}));
vi.mock("@/lib/server/email-triage-worker-pools", () => ({
  processConfiguredEmailTriageWorkers: processConfiguredEmailTriageWorkersMock
}));

vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  advancePendingCategoryInterpretations: vi.fn(async (limit: number) => ({
    compileResults: await processEmailLabelPolicyCompileJobsMock(limit),
    previewResults: await processEmailLabelPolicyJobsMock(limit),
    stalledResults: { failed: 0 }
  }))
}));

vi.mock("@/lib/server/email-triage-runtime-settings", () => ({
  getEmailTriageRuntimeSettings: getEmailTriageRuntimeSettingsMock
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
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

describe("/api/email/triage-jobs", () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.ALBARQUE_INTERNAL_JOB_TOKEN;
    processConfiguredEmailTriageWorkersMock.mockReset().mockResolvedValue([{ worker: { id: "minimax-primary" }, results: [{ jobId: "job-1", ok: true }] }]);
    processEmailLabelPolicyJobsMock.mockReset().mockResolvedValue([{ jobId: "policy-1", ok: true }]);
    processEmailLabelPolicyCompileJobsMock.mockReset().mockResolvedValue([{ jobId: "compile-1", ok: true }]);
    processEmailTriageRuleJobsMock.mockReset().mockResolvedValue([{ jobId: "rule-1", ok: true }]);
    getEmailTriageWorkerHealthMock.mockReset().mockResolvedValue({ pending: 1, failed: 2, deadLettered: 3, oldestPendingAt: "2026-06-19T00:00:00.000Z" });
    getEmailTriageOperatorMetricsMock.mockReset().mockResolvedValue({
      since: "2026-06-19T00:00:00.000Z",
      jobs: { total: 1, pending: 1, running: 0, succeeded: 0, failed: 0, recentFailures: [] }
    });
    getEmailTriageRuntimeSettingsMock.mockReset().mockResolvedValue({
      workers: [{ id: "minimax-primary", enabled: true, batchSize: 20, concurrency: 5, model: "minimax-portal/MiniMax-M3", trafficShare: 95 }, { id: "deepseek-primary", enabled: false, batchSize: 20, concurrency: 5, model: "deepseek/deepseek-v4-flash", trafficShare: 5 }]
    });
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
  });

  it("returns operator metrics for the signed-in owner", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/triage-jobs?since=2026-06-19T00:00:00.000Z"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      metrics: expect.objectContaining({ since: "2026-06-19T00:00:00.000Z" })
    });
    expect(requireAuthenticatedUserMock).toHaveBeenCalled();
    expect(getEmailTriageOperatorMetricsMock).toHaveBeenCalledWith({ since: "2026-06-19T00:00:00.000Z" });
  });

  it("allows internal-token metrics access without a session", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/triage-jobs", {
      headers: { "x-albarque-job-token": "internal" }
    }));

    expect(response.status).toBe(200);
    expect(requireAuthenticatedUserMock).not.toHaveBeenCalled();
  });

  it("returns only warning inputs to the scheduled worker without loading the full metrics", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/triage-jobs?view=health", {
      headers: { "x-albarque-job-token": "internal" }
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      metrics: { jobs: { pending: 1, failed: 2, deadLettered: 3, oldestPendingAt: "2026-06-19T00:00:00.000Z" } }
    });
    expect(getEmailTriageWorkerHealthMock).toHaveBeenCalledOnce();
    expect(getEmailTriageOperatorMetricsMock).not.toHaveBeenCalled();
    expect(requireAuthenticatedUserMock).not.toHaveBeenCalled();
    expect(processConfiguredEmailTriageWorkersMock).not.toHaveBeenCalled();
  });

  it("still rejects a signed-out health request with an invalid internal token", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/triage-jobs?view=health", {
      headers: { "x-albarque-job-token": "invalid" }
    }));

    expect(response.status).toBe(401);
    expect(getEmailTriageWorkerHealthMock).not.toHaveBeenCalled();
    expect(getEmailTriageOperatorMetricsMock).not.toHaveBeenCalled();
  });

  it("returns 401 when metrics caller is not signed in", async () => {
    requireAuthenticatedUserMock.mockRejectedValue(new AuthRequiredError());
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/triage-jobs"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
  });

  it("processes jobs for internal token POST requests and clamps limit", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/triage-jobs", {
      method: "POST",
      headers: { "x-albarque-job-token": "internal", "content-type": "application/json" },
      body: JSON.stringify({ limit: 0 })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      workerRuns: [{ worker: { id: "minimax-primary" }, results: [{ jobId: "job-1", ok: true }] }],
      compileResults: [{ jobId: "compile-1", ok: true }],
      policyResults: [{ jobId: "policy-1", ok: true }],
      stalledResults: { failed: 0 },
      ruleResults: [{ jobId: "rule-1", ok: true }],
      settings: expect.objectContaining({ workers: expect.any(Array) })
    });
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).toHaveBeenCalledWith(1);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(1);
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(1);
  });

  it("runs approved rule applications in the regular recovery cycle without category compilation", async () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/triage-jobs", {
      method: "POST",
      headers: { "x-albarque-job-token": "internal", "content-type": "application/json" },
      body: JSON.stringify({ limit: 99, concurrency: 99, triageOnly: true })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      workerRuns: [{ worker: { id: "minimax-primary" }, results: [{ jobId: "job-1", ok: true }] }],
      ruleResults: [{ jobId: "rule-1", ok: true }],
      settings: expect.objectContaining({ workers: expect.any(Array) })
    });
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).not.toHaveBeenCalled();
    expect(processEmailLabelPolicyJobsMock).not.toHaveBeenCalled();
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(99);
  });
});
