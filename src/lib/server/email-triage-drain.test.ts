// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ probe: vi.fn(), work: vi.fn(), health: vi.fn(), rules: vi.fn(), gmail: vi.fn(), settings: vi.fn(), profiles: vi.fn(), workers: vi.fn(), recent: vi.fn() }));
vi.mock("./email-triage-recovery", () => ({probeDueTriageRoute: m.probe}));
vi.mock("./email-recent-triage", () => ({ discoverRecentMailTriage: m.recent }));
vi.mock("./email-triage", () => ({ getEmailTriageWorkerHealth: m.health, processEmailTriageRuleJobs: m.rules }));
vi.mock("./email-triage-pipeline", () => ({ runGmailInboundPipeline: m.gmail }));
vi.mock("./email-triage-runtime-settings", () => ({ getEmailTriageRuntimeSettings: m.settings, getEnabledEmailTriageWorkerProfiles: m.profiles }));
vi.mock("./email-work-store", () => ({ processEmailWorkExtractionJobs: m.work }));
vi.mock("./email-triage-worker-pools", () => ({ processConfiguredEmailTriageWorkers: m.workers }));
const localAi = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock("./local-ai", () => ({ syncLocalTriageWorker: localAi.sync }));
const stale = vi.hoisted(() => ({ close: vi.fn(), settle: vi.fn() }));
const lapse = vi.hoisted(() => ({ supersede: vi.fn(), rows: [] as Array<{ user_id: string }> }));
vi.mock("./review-store", () => ({ supersedeLapsedReviewPackets: lapse.supersede }));
const wake = vi.hoisted(() => ({ rpc: vi.fn(async () => ({ data: 0, error: null })) }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: wake.rpc, from: () => ({ select: () => ({ in: () => ({ limit: async () => ({ data: lapse.rows, error: null }) }) }) }) }) }));
vi.mock("./email-stale-requests", () => ({ closeLapsedRequests: stale.close, closeSettledRequests: stale.settle }));
import { drainEmailTriage, runSnoozeWakeStep, runGmailInboundStep, runLapsedSuggestionStep, runRecentTriageDiscoveryStep, runStaleRequestStep, runTriageWorkersStep, triageHealthWarnings } from "./email-triage-drain";

const now = () => Date.parse("2026-11-20T03:00:00Z");
beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.settings.mockResolvedValue({ mode: "evidence" }); m.profiles.mockResolvedValue([{ batchSize: 3 }, { batchSize: 8 }]);
  m.gmail.mockResolvedValue([]); m.workers.mockResolvedValue([{ results: [{}, {}] }, { results: [{}] }]); m.rules.mockResolvedValue([{}]);
  m.health.mockResolvedValue({ pending: 0, failed: 0, deadLettered: 0, recentDeadLettered: 0 });
  m.work.mockResolvedValue([]);
  m.recent.mockResolvedValue({ requests: 0, queued: 0 });
});

describe("step functions the routes call", () => {
  it("imports Gmail mail with the largest enabled worker batch size", async () => {
    expect(await runGmailInboundStep()).toEqual({ gmailResults: [], settings: { mode: "evidence" } });
    expect(m.gmail).toHaveBeenCalledExactlyOnceWith(8);
  });
  it("uses a batch of one when no worker is enabled", async () => {
    m.profiles.mockResolvedValue([]);
    await runGmailInboundStep();
    expect(m.gmail).toHaveBeenCalledExactlyOnceWith(1);
  });
  it("runs triage workers and rule jobs together and reports settings", async () => {
    expect(await runTriageWorkersStep(5)).toEqual({ workerRuns: [{ results: [{}, {}] }, { results: [{}] }], ruleResults: [{}], settings: { mode: "evidence" } });
    expect(m.workers).toHaveBeenCalledExactlyOnceWith(); expect(m.rules).toHaveBeenCalledExactlyOnceWith(5);
  });
  it("admits recent-mail triage before the workers claim", async () => {
    const order: string[] = [];
    m.recent.mockImplementation(async () => { order.push("recent"); return { requests: 1, queued: 3 }; });
    m.workers.mockImplementation(async () => { order.push("workers"); return []; });
    await runTriageWorkersStep(5);
    expect(order).toEqual(["recent", "workers"]);
  });
  it("never fails the triage pass when recent-mail discovery fails", async () => {
    m.recent.mockRejectedValue(new TypeError("down"));
    const log = vi.fn();
    expect(await runRecentTriageDiscoveryStep(log)).toBe(0);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage recent_triage_failed TypeError");
    await expect(runTriageWorkersStep(5)).resolves.toBeTruthy();
  });
});

describe("triageHealthWarnings", () => {
  it("is quiet when healthy", async () => expect(await triageHealthWarnings(now)).toEqual([]));
  it("reports failures, dead letters and stale pending work", async () => {
    m.health.mockResolvedValue({ pending: 4, failed: 2, deadLettered: 650, recentDeadLettered: 18, oldestPendingAt: "2026-11-20T02:44:00Z" });
    expect(await triageHealthWarnings(now)).toEqual(["failed=2", "deadLettered7d=18", "pendingOlderThan15m=4"]);
  });
  it("stays quiet about old dead letters, which are never replayed or cleared", async () => {
    m.health.mockResolvedValue({ pending: 0, failed: 0, deadLettered: 632, recentDeadLettered: 0 });
    expect(await triageHealthWarnings(now)).toEqual([]);
  });
  it("does not call fresh pending work stale", async () => {
    m.health.mockResolvedValue({ pending: 4, failed: 0, deadLettered: 0, recentDeadLettered: 0, oldestPendingAt: "2026-11-20T02:50:00Z" });
    expect(await triageHealthWarnings(now)).toEqual([]);
  });
  it("never throws", async () => {
    m.health.mockRejectedValue(new Error("private"));
    expect(await triageHealthWarnings(now)).toEqual(["health_unavailable"]);
  });
});

describe("drainEmailTriage", () => {
  // The hourly lapsed-suggestion (minutes 0-4) and stale-request (minutes 10-14) steps read the
  // real clock; keep these runs outside both windows so the result does not depend on when CI runs.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T03:30:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  it("runs the Gmail step, then the workers with the scheduled rule limit, and counts the jobs", async () => {
    const order: string[] = [];
    m.gmail.mockImplementation(async () => { order.push("gmail"); return []; });
    m.workers.mockImplementation(async () => { order.push("workers"); return [{ results: [{}, {}] }]; });
    const lines: string[] = [];
    expect(await drainEmailTriage((line) => lines.push(line))).toEqual({ processed: 3 });
    expect(order).toEqual(["gmail", "workers"]);
    expect(m.rules).toHaveBeenCalledExactlyOnceWith(5);
    expect(lines).toEqual([]);
  });
  it("on the desktop, points triage at the saved provider before the workers claim, and never fails on it", async () => {
    vi.stubEnv("ALBARQUE_DESKTOP", "1");
    try {
      const order: string[] = [];
      localAi.sync.mockImplementation(async () => { order.push("sync"); return { changed: true, moved: 70 }; });
      m.workers.mockImplementation(async () => { order.push("workers"); return []; });
      const lines: string[] = [];
      await drainEmailTriage((line) => lines.push(line));
      expect(order).toEqual(["sync", "workers"]);
      expect(lines).toEqual(["[background-drain] queue=email-triage local_worker_jobs_moved=70"]);
      localAi.sync.mockRejectedValue(new Error("private"));
      lines.length = 0;
      await drainEmailTriage((line) => lines.push(line));
      expect(lines).toEqual(["[background-drain] queue=email-triage local_worker_sync_failed"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("logs health warnings without failing the run", async () => {
    m.health.mockResolvedValue({ pending: 0, failed: 0, deadLettered: 633, recentDeadLettered: 1 });
    const lines: string[] = [];
    await drainEmailTriage((line) => lines.push(line));
    expect(lines).toEqual(["[background-drain] queue=email-triage health deadLettered7d=1"]);
  });
  it("stops before the workers when the Gmail step fails, as the old trigger did", async () => {
    m.gmail.mockRejectedValue(new Error("GMAIL_SYNC_UNAVAILABLE"));
    await expect(drainEmailTriage(() => {})).rejects.toThrow("GMAIL_SYNC_UNAVAILABLE");
    expect(m.workers).not.toHaveBeenCalled();
  });
  it("sweeps pending proposal-extraction jobs after the workers and counts them", async () => {
    m.work.mockResolvedValue([{}, {}]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 6 });
    expect(m.work).toHaveBeenCalledExactlyOnceWith(5);
  });
  it("reports a failed proposal-extraction sweep without failing the triage pass", async () => {
    m.work.mockRejectedValue(new TypeError("private detail"));
    const lines: string[] = [];
    expect(await drainEmailTriage((line) => lines.push(line))).toEqual({ processed: 4 });
    expect(lines).toEqual(["[background-drain] queue=email-triage work_extraction_failed TypeError"]);
  });
  it("drains multiple triage and work waves when batches are full and stops when short or on error", async () => {
    const fullBatch = Array.from({ length: 20 }, () => ({ ok: true }));
    m.workers
      .mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: fullBatch }])
      .mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: [{ ok: true }, { ok: true }] }]);
    m.work
      .mockResolvedValueOnce([{ ok: true }, { ok: true }, { ok: true }, { ok: true }, { ok: true }])
      .mockResolvedValueOnce([{ ok: true }]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 29 });
    expect(m.workers).toHaveBeenCalledTimes(2);
    expect(m.rules).toHaveBeenCalledExactlyOnceWith(5);
    expect(m.work).toHaveBeenCalledTimes(2);
  });
  it("stops multi-wave draining when a worker or work wave reports a failure", async () => {
    const failedBatch = [...Array.from({ length: 19 }, () => ({ ok: true })), { ok: false }];
    m.workers.mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: failedBatch }]);
    m.work.mockResolvedValueOnce([{ ok: true }, { ok: true }, { ok: true }, { ok: true }, { ok: false }]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 26 });
    expect(m.workers).toHaveBeenCalledTimes(1);
    expect(m.work).toHaveBeenCalledTimes(1);
  });
  it("continues draining across waves when only transient automatic_busy or capacity_wait deferrals occur alongside succeeded jobs", async () => {
    const busyWave = [
      ...Array.from({ length: 15 }, () => ({ ok: true })),
      ...Array.from({ length: 5 }, () => ({ ok: false, error: "LLM_BLOCKED: automatic_busy" })),
    ];
    const capacityWave = [
      ...Array.from({ length: 18 }, () => ({ ok: true })),
      ...Array.from({ length: 2 }, () => ({ ok: false, error: "LLM_BLOCKED: capacity_wait" })),
    ];
    m.workers
      .mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: busyWave }])
      .mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: capacityWave }])
      .mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: [{ ok: true }] }]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 42 });
    expect(m.workers).toHaveBeenCalledTimes(3);
  });
  it("caps multi-wave triage draining at 20 passes per tick", async () => {
    const fullBatch = Array.from({ length: 20 }, () => ({ ok: true }));
    m.workers.mockResolvedValue([{ worker: { batchSize: 20 }, results: fullBatch }]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 401 });
    expect(m.workers).toHaveBeenCalledTimes(20);
  });
  it("drains continuously across 5+ waves until a short batch occurs without artificial wave caps", async () => {
    const fullBatch = Array.from({ length: 20 }, () => ({ ok: true }));
    const fullWork = Array.from({ length: 5 }, () => ({ ok: true }));
    for (let i = 0; i < 5; i++) {
      m.workers.mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: fullBatch }]);
      m.work.mockResolvedValueOnce(fullWork);
    }
    m.workers.mockResolvedValueOnce([{ worker: { batchSize: 20 }, results: [{ ok: true }] }]);
    m.work.mockResolvedValueOnce([{ ok: true }, { ok: true }]);
    expect(await drainEmailTriage(() => {})).toEqual({ processed: 129 });
    expect(m.workers).toHaveBeenCalledTimes(6);
    expect(m.work).toHaveBeenCalledTimes(6);
  });
  it("throttles external Gmail inbound polling within 60 seconds on rapid wakeups", async () => {
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    await drainEmailTriage(() => {});
    expect(m.gmail).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-11-20T04:00:05Z"));
    await drainEmailTriage(() => {});
    expect(m.gmail).toHaveBeenCalledTimes(1);
    expect(m.workers).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date("2026-11-20T04:01:05Z"));
    await drainEmailTriage(() => {});
    expect(m.gmail).toHaveBeenCalledTimes(2);
  });
});

describe("lapsed suggestion expiry", () => {
  beforeEach(() => { lapse.supersede.mockReset(); lapse.rows = [{ user_id: "a" }, { user_id: "b" }, { user_id: "a" }]; });
  it("closes lapsed suggestions once an hour for each user with pending suggestions", async () => {
    lapse.supersede.mockResolvedValueOnce({ closed: 2, skipped: 0 }).mockResolvedValueOnce({ closed: 1, skipped: 1 });
    const log = vi.fn();
    const at = new Date("2026-11-21T14:02:00Z");
    expect(await runLapsedSuggestionStep(log, at)).toBe(3);
    expect(lapse.supersede.mock.calls.map(call => call[0])).toEqual(["a", "b"]);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage lapsed_suggestions_closed=3");
  });
  it("does nothing outside the first five minutes of the hour", async () => {
    expect(await runLapsedSuggestionStep(vi.fn(), new Date("2026-11-21T14:07:00Z"))).toBe(0);
    expect(lapse.supersede).not.toHaveBeenCalled();
  });
  it("never fails the triage pass", async () => {
    lapse.supersede.mockRejectedValue(new TypeError("boom"));
    const log = vi.fn();
    expect(await runLapsedSuggestionStep(log, new Date("2026-11-21T14:00:00Z"))).toBe(0);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage lapsed_suggestions_failed TypeError");
  });
});

describe("closing requests that can no longer be acted on", () => {
  const usersDb = (rows: Array<{ user_id: string }>, error: { message: string } | null = null) => ({
    from: () => ({ select: () => ({ eq: () => ({ in: () => ({ lt: () => ({ limit: async () => ({ data: rows, error }) }) }) }) }) }),
  }) as never;
  const at = new Date("2026-11-22T14:12:00Z");
  it("closes lapsed requests for each user with open requests, and logs the total", async () => {
    stale.close.mockReset().mockResolvedValueOnce({ closed: 3 }).mockResolvedValueOnce({ closed: 0 });
    stale.settle.mockReset().mockResolvedValueOnce({ closed: 1 }).mockResolvedValueOnce({ closed: 0 });
    const log = vi.fn();
    expect(await runStaleRequestStep(log, at, usersDb([{ user_id: "a" }, { user_id: "a" }, { user_id: "b" }]))).toBe(4);
    expect(stale.close.mock.calls.map(call => call[0])).toEqual(["a", "b"]);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage stale_requests_closed=4");
  });
  it("runs once an hour, in minutes ten to fourteen", async () => {
    stale.close.mockReset();
    expect(await runStaleRequestStep(vi.fn(), new Date("2026-11-22T14:09:00Z"), usersDb([{ user_id: "a" }]))).toBe(0);
    expect(await runStaleRequestStep(vi.fn(), new Date("2026-11-22T14:15:00Z"), usersDb([{ user_id: "a" }]))).toBe(0);
    expect(stale.close).not.toHaveBeenCalled();
  });
  it("never fails the triage pass", async () => {
    const log = vi.fn();
    expect(await runStaleRequestStep(log, at, usersDb([], { message: "down" }))).toBe(0);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage stale_requests_failed Error");
  });
});

describe("snooze wake step", () => {
  it("wakes due snoozes in bounded batches and reports the count", async () => {
    wake.rpc.mockResolvedValueOnce({ data: 3, error: null });
    const log = vi.fn();
    expect(await runSnoozeWakeStep(log)).toBe(3);
    expect(wake.rpc).toHaveBeenLastCalledWith("om_wake_snoozed_email", { p_limit: 500 });
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage snoozes_woken=3");
  });
  it("is quiet when nothing is due and never fails the triage pass", async () => {
    const log = vi.fn();
    expect(await runSnoozeWakeStep(log)).toBe(0);
    expect(log).not.toHaveBeenCalled();
    wake.rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } } as never);
    expect(await runSnoozeWakeStep(log)).toBe(0);
    expect(log).toHaveBeenCalledWith("[background-drain] queue=email-triage snooze_wake_failed Error");
  });
  it("runs on every drain pass", async () => {
    wake.rpc.mockClear();
    await drainEmailTriage(() => undefined);
    expect(wake.rpc).toHaveBeenCalledWith("om_wake_snoozed_email", { p_limit: 500 });
  });
});
