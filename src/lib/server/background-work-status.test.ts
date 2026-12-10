// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ triage: vi.fn() }));
vi.mock("./email-triage", () => ({ getEmailTriageWorkerHealth: m.triage }));
import { readBackgroundWorkStatus } from "./background-work-status";

const NOW = Date.parse("2026-12-10T12:00:00Z");
function db(rows: Array<{ job_key: string; last_ran_at: string }>) {
  return { from: () => ({ select: () => ({ like: async () => ({ data: rows, error: null }) }) }) } as never;
}

afterEach(() => { vi.unstubAllEnvs(); m.triage.mockReset(); });

it("reports failing queues and mail that has waited too long to be sorted", async () => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  m.triage.mockResolvedValue({ pending: 10, failed: 2, oldestPendingAt: "2026-12-10T11:00:00Z" });
  const status = await readBackgroundWorkStatus(db([
    { job_key: "background_drain:agent-memory:ok", last_ran_at: "2026-12-10T11:58:00Z" },
    { job_key: "background_drain:agent-memory:error", last_ran_at: "2026-12-10T11:59:00Z" },
    { job_key: "background_drain:mail-sync:ok", last_ran_at: "2026-12-10T11:59:30Z" },
  ]), () => NOW);
  expect(status.running).toBe(true);
  expect(status.queues.find((q) => q.name === "agent-memory")?.state).toBe("failing");
  expect(status.queues.find((q) => q.name === "mail-sync")?.state).toBe("healthy");
  expect(status).toMatchObject({ mailWaiting: 10, mailFailed: 2 });
});

it("does not count mail that only just arrived, and says when background work is off", async () => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  vi.stubEnv("ALBARQUE_BACKGROUND", "off");
  m.triage.mockResolvedValue({ pending: 3, failed: 0, oldestPendingAt: "2026-12-10T11:55:00Z" });
  const status = await readBackgroundWorkStatus(db([]), () => NOW);
  expect(status).toMatchObject({ running: false, mailWaiting: 0, mailFailed: 0 });
});
