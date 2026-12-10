// @vitest-environment node
import { expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ memory: vi.fn(), mail: vi.fn(), sends: vi.fn(), updates: vi.fn(), calendar: vi.fn(), triage: vi.fn(), routines: vi.fn(), chats: vi.fn(), projects: vi.fn(), recurring: vi.fn(), notes: vi.fn(), extensionMail: vi.fn(), companion: vi.fn(), learning: vi.fn(), audit: vi.fn() }));
vi.mock("../agent-memory-maintenance", () => ({ processAgentMemoryBatch: m.memory }));
vi.mock("../mail-sync-drain", () => ({ drainMailSync: m.mail }));
vi.mock("../email-send-queue", () => ({ processDueEmailSends: m.sends }));
vi.mock("../connected-updates-drain", () => ({ drainConnectedUpdates: m.updates }));
vi.mock("../email-triage-drain", () => ({ drainEmailTriage: m.triage }));
vi.mock("../manager-routines-drain", () => ({ drainManagerRoutines: m.routines }));
vi.mock("../manager-chats-drain", () => ({ drainManagerChats: m.chats }));
vi.mock("../project-reply-refresh", () => ({ drainProjectReplies: m.projects }));
vi.mock("../recurring-tasks", () => ({ drainRecurringTasks: m.recurring }));
vi.mock("../note-memory-learning", () => ({ drainNoteMemoryLearning: m.notes }));
vi.mock("../extensions/mail-matcher", () => ({ drainExtensionMail: m.extensionMail }));
vi.mock("../extensions/companion", () => ({ drainExtensionCompanion: m.companion }));
vi.mock("../email-learning", () => ({ drainSentEmailLearning: m.learning }));
vi.mock("../memory-audit", () => ({ drainMemoryAudit: m.audit }));
import { BACKGROUND_DRAIN_SCHEDULE } from "./schedule";

const find = (name: string) => BACKGROUND_DRAIN_SCHEDULE.find((queue) => queue.name === name)!;

it("declares unique, heartbeat-safe queue names with sane timings", () => {
  const names = BACKGROUND_DRAIN_SCHEDULE.map((queue) => queue.name);
  expect(new Set(names).size).toBe(names.length);
  for (const queue of BACKGROUND_DRAIN_SCHEDULE) {
    expect(queue.name).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(queue.everyMs).toBeGreaterThanOrEqual(15_000);
    // A run limit shorter than the cadence, or under five minutes, would have the watchdog kill healthy work.
    expect(queue.maxRunMs).toBeGreaterThanOrEqual(Math.max(queue.everyMs, 300_000));
    for (const name of [...queue.secrets, ...queue.flags]) expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(queue.secrets.filter((name) => queue.flags.includes(name))).toEqual([]);
    expect(typeof queue.drain).toBe("function");
  }
});

it("keeps every queue at the cadence its old trigger had, except scheduled sends and project replies at 15 seconds, email triage at 30 seconds and mail sync every minute, and runs note learning, extension mail, the journal companion and sent-email learning every five minutes, and the memory audit hourly", () => {
  const cadence = Object.fromEntries(BACKGROUND_DRAIN_SCHEDULE.map((queue) => [queue.name, queue.everyMs]));
  expect(cadence).toEqual({
    "recurring-tasks": 60_000, "agent-memory": 60_000, "mail-sync": 60_000, "email-send-queue": 15_000, "connected-updates": 60_000,
    "email-triage": 30_000, "manager-routines": 300_000, "manager-chats": 60_000, "project-replies": 15_000, "note-memory-learning": 300_000, "extension-mail": 300_000, "extension-companion": 300_000, "email-learning": 300_000, "memory-audit": 3_600_000,
  });
});

it("gives a queue that can run several model calls a long run limit", () => {
  for (const name of ["email-triage", "manager-routines"]) expect(find(name).maxRunMs).toBeGreaterThanOrEqual(1_800_000);
});

it("requires the task executor configuration only for chat and task recovery", () => {
  for (const queue of BACKGROUND_DRAIN_SCHEDULE) expect(queue.secrets.includes("ALBARQUE_OPENCODE_TENANTS")).toBe(queue.name === "manager-chats");
});

it("binds each queue to its one drain function and passes the stop signal where the drain takes one", async () => {
  const signal = new AbortController().signal;
  const cases: Array<[string, ReturnType<typeof vi.fn>, unknown[]]> = [
    ["agent-memory", m.memory, []], ["mail-sync", m.mail, [signal]], ["email-send-queue", m.sends, []], ["connected-updates", m.updates, [signal]],
    ["email-triage", m.triage, []], ["manager-routines", m.routines, []], ["manager-chats", m.chats, []], ["project-replies", m.projects, [signal]], ["recurring-tasks", m.recurring, [signal]], ["note-memory-learning", m.notes, [signal]], ["extension-mail", m.extensionMail, [signal]], ["extension-companion", m.companion, [signal]], ["email-learning", m.learning, []], ["memory-audit", m.audit, []],
  ];
  for (const [name, fn, args] of cases) {
    fn.mockResolvedValue({ processed: 2 });
    await expect(find(name).drain(signal)).resolves.toMatchObject({ processed: 2 });
    expect(fn).toHaveBeenCalledExactlyOnceWith(...args);
  }
  expect(BACKGROUND_DRAIN_SCHEDULE).toHaveLength(cases.length);
});
