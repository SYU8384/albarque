// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  drafts: vi.fn(), health: vi.fn(), proactive: vi.fn(), actions: vi.fn(), emailActions: vi.fn(), backstop: vi.fn(),
  reconcile: vi.fn(), deletes: vi.fn(), recurring: vi.fn(), contacts: vi.fn(), memoryContacts: vi.fn(), memory: vi.fn(), affiliations: vi.fn(),
}));
vi.mock("./manager-updates-drafts", () => ({ processProactiveDraftJobs: m.drafts }));
vi.mock("./llm-admin-store", () => ({ refreshLlmHealthIfDue: m.health }));
vi.mock("./manager-updates", () => ({ processProactiveEmails: m.proactive }));
vi.mock("./manager-updates-actions", () => ({ processProactiveActionJobs: m.actions }));
vi.mock("./email-action-jobs", () => ({ processEmailActionJobs: m.emailActions }));
vi.mock("./task-reconcile-throttle", () => ({ claimTaskReconcileBackstop: m.backstop }));
vi.mock("./task-integrations", () => ({ reconcileLinkedGoogleTasks: m.reconcile, processCalendarDeleteOutbox: m.deletes }));
vi.mock("./recurring-context", () => ({ learnRecurringContext: m.recurring }));
vi.mock("./contact-reconciliation", () => ({ processContactReconciliation: m.contacts }));
vi.mock("./memory-contact-proposals", () => ({ processMemoryContactJobs: m.memoryContacts }));
vi.mock("./memory-reconciliation", () => ({ processMemoryReconciliationJobs: m.memory }));
vi.mock("./affiliation-discovery", () => ({ processAffiliationDiscovery: m.affiliations }));
import { drainManagerRoutines, runManagerRoutines } from "./manager-routines-drain";

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.drafts.mockResolvedValue([]); m.health.mockResolvedValue({ checked: true }); m.proactive.mockResolvedValue({ processed: 0 });
  m.actions.mockResolvedValue({ processed: 0 }); m.emailActions.mockResolvedValue({ processed: 0 }); m.backstop.mockResolvedValue(false);
  m.recurring.mockResolvedValue([]); m.contacts.mockResolvedValue([]); m.memoryContacts.mockResolvedValue([]); m.memory.mockResolvedValue({ processed: 0 }); m.affiliations.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
/** A clock that jumps to the given elapsed time on each read after the first. */
const clock = (...elapsed: number[]) => { let i = -1; return () => (i++ < 0 ? 0 : elapsed[Math.min(i - 1, elapsed.length - 1)]); };

describe("runManagerRoutines", () => {
  it("runs every step in order with the fixed limits on a quiet tick", async () => {
    const order: string[] = [];
    for (const [name, fn] of Object.entries(m)) { const value = await fn(); fn.mockImplementation(async () => { order.push(name); return value; }); }
    const result = await runManagerRoutines();
    expect(order).toEqual(["drafts", "health", "proactive", "actions", "emailActions", "backstop", "recurring", "contacts", "memoryContacts", "memory", "affiliations"]);
    expect(m.proactive).toHaveBeenCalledWith(1); expect(m.emailActions).toHaveBeenCalledWith(3);
    expect(m.contacts).toHaveBeenCalledWith(1); expect(m.memoryContacts).toHaveBeenCalledWith(1); expect(m.memory).toHaveBeenCalledWith(1);
    expect(Object.keys(result).sort()).toEqual(["actionJobs", "affiliationDiscovery", "contactReconciliation", "llmHealth", "memoryContacts", "memoryReconciliation", "proactive", "proactiveActions", "proactiveDrafts", "recurringContext", "taskReconcile"]);
    expect(result.taskReconcile).toEqual({ claimed: false });
  });

  it("gives the whole tick to a claimed user-requested draft", async () => {
    m.drafts.mockResolvedValue([{ id: "draft" }]);
    expect(await runManagerRoutines()).toEqual({ proactiveDrafts: [{ id: "draft" }], deferred: true });
    expect(m.health).not.toHaveBeenCalled(); expect(m.proactive).not.toHaveBeenCalled(); expect(m.memory).not.toHaveBeenCalled();
  });

  it("runs the daily reconcile backstop only when its slot is claimed", async () => {
    m.backstop.mockResolvedValue(true); m.reconcile.mockResolvedValue({ checked: 4 }); m.deletes.mockResolvedValue({ deleted: 1 });
    const result = await runManagerRoutines();
    expect(m.reconcile).toHaveBeenCalledWith(100); expect(m.deletes).toHaveBeenCalledWith(100);
    expect(result.taskReconcile).toEqual({ claimed: true, reconcile: { checked: 4 }, calendarDeletes: { deleted: 1 } });
  });

  it("keeps going when a step fails and reports the same fallbacks as before", async () => {
    m.drafts.mockRejectedValue(new Error("x")); m.health.mockRejectedValue(new Error("x")); m.proactive.mockRejectedValue(new Error("x"));
    m.actions.mockRejectedValue(new Error("x")); m.emailActions.mockRejectedValue(new Error("x")); m.backstop.mockRejectedValue(new Error("x"));
    m.recurring.mockRejectedValue(new Error("x")); m.memory.mockRejectedValue(new Error("x"));
    const result = await runManagerRoutines();
    expect(result).toMatchObject({
      proactiveDrafts: [], llmHealth: { checked: false, error: "health_unavailable" }, proactive: { error: "updates_unavailable" },
      proactiveActions: { error: "updates_actions_unavailable" }, actionJobs: { processed: 0 }, taskReconcile: { claimed: false }, recurringContext: [{ ok: false }],
    });
  });

  it("skips the optional steps once a recurring-context job was claimed", async () => {
    m.recurring.mockResolvedValue([{ ok: true }]);
    const result = await runManagerRoutines();
    expect(m.contacts).not.toHaveBeenCalled(); expect(m.memoryContacts).not.toHaveBeenCalled(); expect(m.memory).not.toHaveBeenCalled();
    expect(result).toMatchObject({ contactReconciliation: [], memoryContacts: [], memoryReconciliation: { deferred: true } });
  });

  it("defers memory reconciliation when a memory-contact job ran", async () => {
    m.memoryContacts.mockResolvedValue([{ id: 1 }]);
    expect((await runManagerRoutines()).memoryReconciliation).toEqual({ deferred: true });
    expect(m.memory).not.toHaveBeenCalled();
  });

  it("keeps the 60 and 90 second gates", async () => {
    await runManagerRoutines(clock(61_000));
    expect(m.recurring).not.toHaveBeenCalled(); expect(m.contacts).toHaveBeenCalled();
    for (const fn of [m.recurring, m.contacts, m.memoryContacts, m.memory]) fn.mockClear();
    const late = await runManagerRoutines(clock(91_000));
    expect(m.contacts).not.toHaveBeenCalled(); expect(m.memoryContacts).not.toHaveBeenCalled(); expect(m.memory).not.toHaveBeenCalled();
    expect(late.memoryReconciliation).toEqual({ deferred: true });
  });
});

describe("drainManagerRoutines", () => {
  it("counts the work a tick claimed", async () => {
    m.emailActions.mockResolvedValue({ processed: 2 }); m.backstop.mockResolvedValue(true); m.reconcile.mockResolvedValue({}); m.deletes.mockResolvedValue({});
    m.contacts.mockResolvedValue([{}]); m.memoryContacts.mockResolvedValue([{}, {}]);
    expect(await drainManagerRoutines()).toEqual({ processed: 2 + 1 + 1 + 2 });
  });
  it("counts a draft-only tick", async () => {
    m.drafts.mockResolvedValue([{}, {}]);
    expect(await drainManagerRoutines()).toEqual({ processed: 2 });
  });
});
