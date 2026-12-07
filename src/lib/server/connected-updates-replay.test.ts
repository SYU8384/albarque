import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { processConnectedAssessments, processConnectedUpdates } from "./connected-updates";
import type { createSupabaseAdmin } from "./supabase-admin";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), run: vi.fn(), recordUsage: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn(() => { throw new Error("Use fixture DB"); }) }));
vi.mock("./ai-capabilities", () => ({ canRunAiJob: async () => true, aiJobAdmission: async () => "run", requireAiJobAdmission: async () => true, aiRuntimeAvailable: () => true }));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ localePreference: "en" }) }));
vi.mock("./email-account-policy", () => ({ withEmailAutomation: async (_owner: string, _id: string, _at: string, _db: unknown, run: () => unknown) => run() }));
vi.mock("./email-evidence", () => ({
 retrieveEmailEvidence: async () => ({ sources: [], coverage: {}, fingerprint: "synthetic" }),
 evidencePacketCurrent: async () => true,
 emailEvidenceAllowsClaims: () => true,
 latestOwnedThreadSend: () => undefined,
}));
vi.mock("./agent-invocation", () => ({ resolveAgentInvocation: mocks.resolve }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: mocks.recordUsage }));

const start = Date.parse("2026-11-16T00:00:00+09:00");
type Scenario = "oversized" | "ordinary" | "stale" | "transient" | "capacity";
type Job = {
 id: string; source_id: string; user_id: string; source_type: "email"; version: string;
 temporal_key: string; lease_token: string | null; assessment_deadline_at?: string; created_at: string; run_after: string;
 attempts: number; status: string; last_error?: string | null; claims: number; scenario: Scenario;
};

beforeEach(() => {
 vi.useFakeTimers();
 vi.setSystemTime(start);
 vi.clearAllMocks();
 vi.stubEnv("ALBARQUE_CONNECTED_UPDATES", "shadow");
 mocks.resolve.mockResolvedValue({ run: mocks.run });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function replay(scenarios: Scenario[], { failMetrics = false, loseFailureWrite = false } = {}) {
 const jobs: Job[] = scenarios.map((scenario, index) => ({
  id: "job-" + index, source_id: "email-" + index, user_id: "fixture-owner", source_type: "email",
  version: "v1", temporal_key: "", lease_token: null, attempts: 0, claims: 0, status: "pending",
  created_at: new Date(start).toISOString(), run_after: new Date(start).toISOString(), scenario,
 }));
 const result = <T,>(data: T) => ({ data, error: null });
 const ready = () => jobs.filter(j => j.status === "pending" && j.attempts < 3 && Date.parse(j.run_after) <= Date.now());
 mocks.run.mockImplementation(async (_message, opts: { usageContext: { jobId: string } }) => {
  const job = jobs.find(row => row.id === opts.usageContext.jobId)!;
  if (job.claims === 1 && job.scenario === "transient") throw new Error("UPDATES_TEMPORARILY_UNAVAILABLE");
  if (job.claims === 1 && job.scenario === "capacity") throw new Error("LLM_BLOCKED: capacity_wait");
  return { reply: JSON.stringify({ decision: "skip", reason: "Fixture acknowledgement" }) };
 });

 const claim = (limit: number, dedicated: boolean) => ready().slice(0, limit).map(job => {
  job.status = "running";
  job.attempts++;
  job.claims++;
  job.lease_token = job.id + "-lease-" + job.claims;
  job.assessment_deadline_at = dedicated ? new Date(Date.now() + 240_000).toISOString() : undefined;
  return { ...job };
 });
 const rpc = vi.fn((name: string, args: Record<string, unknown> = {}) => {
  switch (name) {
   case "om_claim_connected_updates": return result(claim(Number(args.p_limit), false));
   case "om_claim_connected_assessments": return result({ jobs: claim(Number(args.p_limit), true), reaped: 0, busy: false });
   case "om_renew_connected_assessment":
    return { abortSignal: () => result(jobs.some(j => j.id === args.p_id && j.lease_token === args.p_token)) };
   case "om_settle_connected_assessment":
    return { abortSignal: () => {
     const job = jobs.find(j => j.id === args.p_id && j.lease_token === args.p_token);
     if (!job) return result(false);
     Object.assign(job, { status: args.p_status, last_error: args.p_error, lease_token: null });
     return result(true);
    } };
   case "om_ensure_proactive": return result(null);
   case "om_connected_update_source": {
    const job = jobs.find(row => row.source_id === args.p_id)!;
    return result({ type: "email", id: job.source_id, version: job.scenario === "stale" ? "v2" : "v1",
     document: { direction: "incoming", sender: "Fixture <person@example.test>", subject: "Research assistance", received_at: job.created_at },
    });
   }
   case "om_finish_connected_update": {
    const job = jobs.find(row => row.id === args.p_id && row.lease_token === args.p_token)!;
    expect(args.p_shadow).toBe(true);
    job.status = "succeeded";
    job.lease_token = null;
    return result("unchanged");
   }
   case "om_connected_updates_queue_metrics":
    return { abortSignal: () => ({
     data: failMetrics ? null : { ready: ready().length, delayed: jobs.filter(j => j.status === "pending").length - ready().length,
      running: jobs.filter(j => j.status === "running").length, expiredLeases: 0, exhausted: 0,
      oldestReadyMs: ready().length ? Date.now() - start : null,
      oldestReadyCandidateMs: ready().length ? Date.now() - start : null },
     error: failMetrics ? { message: "fixture timeout" } : null,
    }) };
   default: throw new Error("Unexpected RPC " + name);
  }
 });
 const from = (table: string) => {
  const filters = new Map<string, unknown>();
  let patch: Partial<Job> | undefined;
  const execute = () => {
   if (table === "manager_proactive_settings") return result({ user_id: "fixture-owner", paused: false,
    time_zone: "Asia/Tokyo", connected_preferences: { sources: ["email"], notifications: "off" } });
   if (table === "email_messages") return result({ text_body: "I can review the draft before the meeting.", html_body: null });
   if (table !== "manager_update_candidates") throw new Error("Unexpected table " + table);
   if (!patch) {
    const job = jobs.find(row => row.source_id === filters.get("source_id"));
    // Synthetic prior thread evidence that exceeds the actual UTF-8 prompt byte limit.
    return result(job?.scenario === "oversized" ? [{ assessment: { evidence: String.fromCodePoint(0x8a3c, 0x62e0).repeat(6000) } }] : []);
   }
   const matched = jobs.find(j => j.id === filters.get("id") && j.lease_token === filters.get("lease_token"));
   if (!matched || loseFailureWrite) return result(null);
   Object.assign(matched, patch);
   return result({ id: matched.id });
  };
  const q = {
   select: () => q, or: () => q, limit: () => q, order: () => q,
   eq: (field: string, value: unknown) => { filters.set(field, value); return q; },
   update: (values: Partial<Job>) => { patch = values; return q; },
   single: execute, maybeSingle: execute,
   then: (resolve: (response: unknown) => unknown) => resolve(table === "manager_proactive_settings" ? result([]) : execute()),
  };
  return q;
 };
 const db = { rpc, from } as unknown as ReturnType<typeof createSupabaseAdmin>;
 return { jobs, rpc, cycle: () => processConnectedUpdates(db), dedicated: () => processConnectedAssessments(undefined, db) };
}

it("replays 61 versioned jobs with unchanged oversize terminal and bounded transient retries", async () => {
 const { jobs, rpc, cycle } = replay([
  ...Array<Scenario>(22).fill("oversized"), ...Array<Scenario>(36).fill("ordinary"),
  "stale", "transient", "capacity",
 ]);
 const attempts = { claimed: 0, oversized: 0, retriesScheduled: 0, capacityDeferred: 0, terminalFailures: 0 };
 let maximumOversizedBytes = 0;
 let last: Awaited<ReturnType<typeof cycle>> | undefined;
 for (let i = 0; i < 55; i++) {
  vi.setSystemTime(start + 60_000 * i);
  last = await cycle();
  const metrics = last.assessmentMetrics!;
  for (const key of Object.keys(attempts) as (keyof typeof attempts)[]) attempts[key] += metrics.attempts[key];
  maximumOversizedBytes = Math.max(maximumOversizedBytes, metrics.attempts.maxOversizedBytes ?? 0);
  if (i === 0) expect(metrics.queue).toMatchObject({ ready: 59, delayed: 0, oldestReadyMs: 0 });
  if (metrics.queue?.ready === 0 && metrics.queue.delayed === 0) break;
 }
 expect(attempts).toEqual({ claimed: 63, oversized: 22, retriesScheduled: 1, capacityDeferred: 1, terminalFailures: 22 });
 expect(maximumOversizedBytes).toBeGreaterThan(32768);
 expect(last?.assessmentMetrics?.queue).toMatchObject({ ready: 0, delayed: 0, running: 0 });
 expect(jobs.filter(j => j.status === "succeeded")).toHaveLength(39);
 expect(jobs.filter(j => j.scenario === "oversized").every(j =>
  j.status === "failed" && j.claims === 1 && j.attempts === 1 && j.last_error === "UPDATES_CONTEXT_TOO_LARGE"
 )).toBe(true);
 const modelJobs = mocks.run.mock.calls.map(([, options]) => options.usageContext.jobId);
 expect(modelJobs).toHaveLength(40);
 expect(jobs.filter(j => j.scenario === "oversized" || j.scenario === "stale").every(j => !modelJobs.includes(j.id))).toBe(true);
 expect(jobs.find(j => j.scenario === "capacity")?.attempts).toBe(1);
 expect(rpc.mock.calls.some(([name]) => name === "om_publish_connected_updates")).toBe(false);
 vi.setSystemTime(start + 24 * 60 * 60_000);
 expect((await cycle()).processed).toBe(0);
});

it("keeps processing when metrics are unavailable and reports a lost failure write", async () => {
 const { cycle } = replay(["oversized"], { failMetrics: true, loseFailureWrite: true });
 expect(await cycle()).toMatchObject({
  processed: 1,
  errors: ["assessment_unavailable", "queue_metrics_unavailable"],
  assessmentMetrics: { queue: null, attempts: { claimed: 1, oversized: 1, failureWritesLost: 1, terminalFailures: 0 } },
 });
});

it("allows two dedicated worker requests to assess four distinct jobs concurrently", async () => {
 const { jobs, rpc, dedicated } = replay(Array<Scenario>(5).fill("ordinary"));
 const entered = new Set<string>();
 const allRunning = Promise.withResolvers<void>();
 const finish = Promise.withResolvers<void>();
 mocks.run.mockImplementation(async (_message, options: {
  beforeInference: () => Promise<void>; usageContext: { jobId: string };
 }) => {
  await options.beforeInference();
  entered.add(options.usageContext.jobId);
  if (entered.size === 4) allRunning.resolve();
  await finish.promise;
  return { reply: JSON.stringify({ decision: "skip", reason: "Fixture acknowledgement" }) };
 });
 const workers = [dedicated(), dedicated()];
 try {
  await allRunning.promise;
  expect(entered.size).toBe(4);
  expect(jobs.filter(j => j.status === "running")).toHaveLength(4);
  expect(jobs.filter(j => j.status === "pending")).toHaveLength(1);
 } finally {
  finish.resolve();
 }
 const results = await Promise.all(workers);
 expect(results.map(r => r.processed)).toEqual([2, 2]);
 expect(jobs.filter(j => j.status === "succeeded")).toHaveLength(4);
 expect(rpc.mock.calls.filter(([name, args]) => name === "om_renew_connected_assessment" && args?.p_started)).toHaveLength(4);
 expect(rpc.mock.calls.some(([name]) => name === "om_publish_connected_updates")).toBe(false);
});

it("settles oversized evidence via the dedicated lease without starting inference", async () => {
 const { jobs, rpc, dedicated } = replay(["oversized"]);
 const result = await dedicated();
 expect(result.assessmentMetrics?.attempts).toMatchObject({ claimed: 1, oversized: 1, terminalFailures: 1 });
 expect(jobs[0]).toMatchObject({ status: "failed", claims: 1, last_error: "UPDATES_CONTEXT_TOO_LARGE" });
 expect(rpc.mock.calls.some(([name]) => name === "om_renew_connected_assessment")).toBe(false);
 expect(mocks.run).not.toHaveBeenCalled();
});

it("records an ambiguous provider outcome after inference admission without retrying", async () => {
 const { jobs, dedicated } = replay(["ordinary"]);
 mocks.run.mockImplementation(async (_message, options: { beforeInference: () => Promise<void> }) => {
  await options.beforeInference();
  return { error: "LLM_BLOCKED: automatic_settlement_unconfirmed" };
 });
 expect((await dedicated()).assessmentMetrics?.attempts).toMatchObject({ terminalFailures: 1, retriesScheduled: 0 });
 expect(jobs[0]).toMatchObject({ status: "failed", claims: 1, last_error: "UPDATES_ASSESSMENT_OUTCOME_UNCERTAIN" });
 expect((await dedicated()).processed).toBe(0);
});
