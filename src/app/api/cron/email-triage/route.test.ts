import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processConfiguredEmailTriageWorkersMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyJobsMock = vi.hoisted(() => vi.fn());
const processEmailLabelPolicyCompileJobsMock = vi.hoisted(() => vi.fn());
const processEmailTriageRuleJobsMock = vi.hoisted(() => vi.fn());
const processEmailTriageRulePreviewItemsMock = vi.hoisted(() => vi.fn());
const syncPendingGmailInboundMock = vi.hoisted(() => vi.fn());
const getEmailTriageRuntimeSettingsMock = vi.hoisted(() => vi.fn());
const getEnabledEmailTriageWorkerProfilesMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage", () => ({
  processEmailTriageRuleJobs: processEmailTriageRuleJobsMock
}));
vi.mock("@/lib/server/email-triage-rules", () => ({
  processEmailTriageRulePreviewItems: processEmailTriageRulePreviewItemsMock
}));
vi.mock("@/lib/server/email-triage-worker-pools", () => ({
  processConfiguredEmailTriageWorkers: processConfiguredEmailTriageWorkersMock
}));
vi.mock("@/lib/server/email-triage-runtime-settings", () => ({
  getEmailTriageRuntimeSettings: getEmailTriageRuntimeSettingsMock,
  getEnabledEmailTriageWorkerProfiles: getEnabledEmailTriageWorkerProfilesMock
}));
vi.mock("@/lib/server/gmail-inbound", () => ({
  syncPendingGmailInbound: syncPendingGmailInboundMock
}));
vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  advancePendingCategoryInterpretations: vi.fn(async (limit: number) => ({
    compileResults: await processEmailLabelPolicyCompileJobsMock(limit),
    previewResults: await processEmailLabelPolicyJobsMock(limit),
    stalledResults: { failed: 0 }
  }))
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;
const originalVercelCronSecret = process.env.CRON_SECRET;
const originalInternalJobToken = process.env.ALBARQUE_INTERNAL_JOB_TOKEN;

describe("/api/cron/email-triage", () => {
  beforeEach(() => {
    vi.resetModules();
    processConfiguredEmailTriageWorkersMock.mockReset().mockResolvedValue([{ worker: { id: "minimax-primary" }, results: [{ jobId: "job-1", ok: true }] }]);
    processEmailLabelPolicyJobsMock.mockReset().mockResolvedValue([{ jobId: "policy-1", ok: true }]);
    processEmailLabelPolicyCompileJobsMock.mockReset().mockResolvedValue([{ jobId: "compile-1", ok: true }]);
    processEmailTriageRuleJobsMock.mockReset().mockResolvedValue([{ jobId: "rule-1", ok: true }]);
    processEmailTriageRulePreviewItemsMock.mockReset().mockResolvedValue([{ itemId: "preview-1", ok: true }]);
    syncPendingGmailInboundMock.mockReset().mockResolvedValue([]);
    getEmailTriageRuntimeSettingsMock.mockReset().mockResolvedValue({ workers: [{ id: "minimax-primary", enabled: true, batchSize: 20, concurrency: 5, model: "minimax-portal/MiniMax-M3", trafficShare: 95 }] });
    getEnabledEmailTriageWorkerProfilesMock.mockReset().mockResolvedValue([{ batchSize: 20 }]);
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
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-triage", { method: "POST" }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processConfiguredEmailTriageWorkersMock).not.toHaveBeenCalled();
    expect(processEmailLabelPolicyJobsMock).not.toHaveBeenCalled();
    expect(processEmailLabelPolicyCompileJobsMock).not.toHaveBeenCalled();
  });

  it("processes jobs with a clamped limit for authorized POST requests", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-triage", {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: JSON.stringify({ limit: 99 })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      triageResults: [{ worker: { id: "minimax-primary" }, results: [{ jobId: "job-1", ok: true }] }],
      compileResults: [{ jobId: "compile-1", ok: true }],
      policyResults: [{ jobId: "policy-1", ok: true }],
      stalledResults: { failed: 0 },
      ruleResults: [{ jobId: "rule-1", ok: true }],
      previewResults: [{ itemId: "preview-1", ok: true }],
      gmailResults: []
    });
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailTriageRulePreviewItemsMock).toHaveBeenCalledWith(20);
    expect(syncPendingGmailInboundMock).toHaveBeenCalledWith({ maxMessages: 20 });
  });

  it("uses persisted controls when the internal worker drains marked Gmail mail", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal-token";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-triage", {
      method: "POST",
      headers: { "x-albarque-job-token": "internal-token", "content-type": "application/json" },
      body: JSON.stringify({ gmailOnly: true, limit: 3 })
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      gmailResults: [],
      settings: expect.objectContaining({ workers: expect.any(Array) })
    });
    expect(syncPendingGmailInboundMock).toHaveBeenCalledWith({ maxMessages: 20 });
    expect(processConfiguredEmailTriageWorkersMock).not.toHaveBeenCalled();
  });

  // Fail-closed regression coverage: when only ALBARQUE_INTERNAL_JOB_TOKEN
  // is configured, requests without a valid token must be rejected. The
  // pre-consolidation route let these through unauthenticated.
  it("rejects requests with no credential when only the internal job token is configured", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal-token";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-triage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({})
    }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processConfiguredEmailTriageWorkersMock).not.toHaveBeenCalled();
    expect(syncPendingGmailInboundMock).not.toHaveBeenCalled();
  });

  it("rejects a wrong internal job token when no cron secret is configured", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal-token";
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/email-triage", {
      method: "POST",
      headers: { "x-albarque-job-token": "wrong-token", "content-type": "application/json" },
      body: JSON.stringify({})
    }));

    expect(response.status).toBe(401);
    expect(processConfiguredEmailTriageWorkersMock).not.toHaveBeenCalled();
    expect(syncPendingGmailInboundMock).not.toHaveBeenCalled();
  });

  it("supports cron GET requests with a query limit", async () => {

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-triage?limit=2", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).toHaveBeenCalledWith(2);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(2);
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(2);
    expect(processEmailTriageRulePreviewItemsMock).toHaveBeenCalledWith(2);
  });

  it("uses the full bounded recovery batch for native cron GET requests", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-triage", {
      headers: { authorization: "Bearer secret" }
    }));

    expect(response.status).toBe(200);
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(20);
    expect(processEmailTriageRulePreviewItemsMock).toHaveBeenCalledWith(20);
  });

  it("accepts Vercel's native CRON_SECRET bearer token", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    process.env.CRON_SECRET = "vercel-secret";
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/email-triage?limit=1", {
      headers: { authorization: "Bearer vercel-secret" }
    }));

    expect(response.status).toBe(200);
    expect(processConfiguredEmailTriageWorkersMock).toHaveBeenCalledWith();
    expect(processEmailLabelPolicyCompileJobsMock).toHaveBeenCalledWith(1);
    expect(processEmailLabelPolicyJobsMock).toHaveBeenCalledWith(1);
    expect(processEmailTriageRuleJobsMock).toHaveBeenCalledWith(1);
    expect(processEmailTriageRulePreviewItemsMock).toHaveBeenCalledWith(1);
  });
});
