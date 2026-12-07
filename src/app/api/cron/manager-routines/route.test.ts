vi.mock("@/lib/server/contact-reconciliation",()=>({processContactReconciliation:vi.fn(async()=>[])}));
vi.mock("@/lib/server/recurring-context",()=>({learnRecurringContext:vi.fn(async()=>[])}));
vi.mock("@/lib/server/memory-contact-proposals",()=>({processMemoryContactJobs:vi.fn(async()=>[])}));
vi.mock("@/lib/server/affiliation-discovery",()=>({processAffiliationDiscovery:vi.fn(async()=>[])}));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/llm-admin-store", () => ({ refreshLlmHealthIfDue: vi.fn().mockResolvedValue({ checked: true }) }));
const memoryReconciliationMock = vi.hoisted(() => vi.fn().mockResolvedValue({ processed: 0, results: [] }));
vi.mock("@/lib/server/memory-reconciliation", () => ({ processMemoryReconciliationJobs: memoryReconciliationMock }));

const proactiveDraftsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/lib/server/manager-updates-drafts", () => ({ processProactiveDraftJobs: proactiveDraftsMock }));

const proactiveMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/lib/server/manager-updates", () => ({ processProactiveEmails: proactiveMock }));
vi.mock("@/lib/server/manager-updates-actions",()=>({processProactiveActionJobs:vi.fn().mockResolvedValue([])}));
const processDueManagerRoutinesMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/manager-routines", () => ({
  processDueManagerRoutines: processDueManagerRoutinesMock,
}));

vi.mock("@/lib/server/email-action-jobs", () => ({
  processEmailActionJobs: vi.fn().mockResolvedValue({ processed: 0, results: [] }),
}));

const reconcileLinkedGoogleTasksMock = vi.hoisted(() => vi.fn());
const processCalendarDeleteOutboxMock = vi.hoisted(() => vi.fn());
const claimTaskReconcileBackstopMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/task-integrations", () => ({
  reconcileLinkedGoogleTasks: reconcileLinkedGoogleTasksMock,
  processCalendarDeleteOutbox: processCalendarDeleteOutboxMock,
}));

vi.mock("@/lib/server/task-reconcile-throttle", () => ({
  claimTaskReconcileBackstop: claimTaskReconcileBackstopMock,
}));

const originalCronSecret = process.env.ALBARQUE_CRON_SECRET;
const originalVercelCronSecret = process.env.CRON_SECRET;
const originalNodeEnv = process.env.NODE_ENV;

describe("/api/cron/manager-routines", () => {
  beforeEach(() => {
    vi.resetModules();
    proactiveDraftsMock.mockReset().mockResolvedValue([]);
    processDueManagerRoutinesMock.mockReset().mockResolvedValue({
    });
    process.env.ALBARQUE_CRON_SECRET = "routine-secret";
    delete process.env.CRON_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    reconcileLinkedGoogleTasksMock.mockReset().mockResolvedValue({ reconciled: 1, results: [] });
    processCalendarDeleteOutboxMock.mockReset().mockResolvedValue({ processed: 0, results: [] });
    claimTaskReconcileBackstopMock.mockReset().mockResolvedValue(false);
  });

  afterEach(() => {
    restore("ALBARQUE_CRON_SECRET", originalCronSecret);
    restore("CRON_SECRET", originalVercelCronSecret);
    restore("NODE_ENV", originalNodeEnv);
  });

  it("recovers requested drafts before scheduled inference within the existing dispatch budget", async () => {
    proactiveDraftsMock.mockResolvedValue([{ jobId: "draft-job", ok: true }]);
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", { method: "POST", headers: { authorization: "Bearer routine-secret" } }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ proactiveDrafts: [{ jobId: "draft-job", ok: true }], deferred: true });
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
  });

  it("rejects an external scheduler request without the bearer secret", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", { method: "POST" }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized." });
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
  });

  it("checks new email without claiming retired routines", async () => {
    proactiveMock.mockClear();
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", {method:"POST",headers:{authorization:"Bearer routine-secret"}}));
    expect(proactiveMock).toHaveBeenCalledWith(1);
    expect(response.status).toBe(200);
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
  });

  it("accepts the external scheduler bearer secret and runs the remaining jobs", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines?limit=99", {
      method: "POST",
      headers: { authorization: "Bearer routine-secret" },
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      proactiveDrafts: [],
      recurringContext: [],
      proactive: [],
      proactiveActions: [],
      actionJobs: { processed: 0, results: [] },
      taskReconcile: { claimed: false },
      llmHealth: { checked: true },
      memoryContacts: [],
      contactReconciliation: [],
      memoryReconciliation: { processed: 0, results: [] },
      affiliationDiscovery: [],
    });
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
    expect(proactiveMock).toHaveBeenCalledWith(1);
    expect(memoryReconciliationMock).toHaveBeenCalledWith(1);
    expect(reconcileLinkedGoogleTasksMock).not.toHaveBeenCalled();
  });

  it("ignores legacy schedule limits", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines?limit=", {
      method: "POST",
      headers: { authorization: "Bearer routine-secret" },
    }));

    expect(response.status).toBe(200);
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
  });

  it("runs the daily task reconcile backstop when the global throttle is stale", async () => {
    claimTaskReconcileBackstopMock.mockResolvedValue(true);
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", {
      method: "POST",
      headers: { authorization: "Bearer routine-secret" },
    }));

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.taskReconcile).toEqual({
      claimed: true,
      reconcile: { reconciled: 1, results: [] },
      calendarDeletes: { processed: 0, results: [] }
    });
    expect(reconcileLinkedGoogleTasksMock).toHaveBeenCalledWith(100);
    expect(processCalendarDeleteOutboxMock).toHaveBeenCalledWith(100);
  });

  it("keeps the cron green when the backstop fails", async () => {
    claimTaskReconcileBackstopMock.mockRejectedValue(new Error("db down"));
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", {
      method: "POST",
      headers: { authorization: "Bearer routine-secret" },
    }));

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.taskReconcile).toEqual({ claimed: false });
    expect(payload.proactive).toEqual([]);
  });

  it("defers a memory claim when earlier jobs leave too little completion time", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    memoryReconciliationMock.mockClear();
    proactiveMock.mockImplementationOnce(async () => {
      clock.mockReturnValue(100000);
      return [];
    });
    try {
      const { POST } = await import("./route");
      const response = await POST(new NextRequest("http://localhost/api/cron/manager-routines", {
        method: "POST", headers: { authorization: "Bearer routine-secret" },
      }));
      expect((await response.json()).memoryReconciliation).toEqual({ deferred: true });
      expect(memoryReconciliationMock).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });
  it("fails closed in production when no scheduler secret is configured", async () => {
    delete process.env.ALBARQUE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    vi.resetModules();
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/cron/manager-routines"));

    expect(response.status).toBe(500);
    expect(processDueManagerRoutinesMock).not.toHaveBeenCalled();
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
