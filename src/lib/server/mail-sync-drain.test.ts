// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ db: vi.fn(), sync: vi.fn(), scan: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: m.db }));
vi.mock("./mail-sync", () => ({ syncMailAccount: m.sync }));
vi.mock("./mailing-lists", () => ({ processMailingListScan: m.scan }));
import { drainMailSync, runMailSyncStep, type MailSyncStep } from "./mail-sync-drain";

const on = { ALBARQUE_MULTI_ACCOUNT_EMAIL: "true", ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS: "true" };
const now = () => Date.parse("2026-11-19T10:00:00.000Z");
function tables(accounts: unknown[] | { error: unknown }, scan: unknown = null) {
  // Like the real query builder, every method chains and the builder itself is awaitable.
  const result = Array.isArray(accounts) ? { data: accounts, error: null } : { data: null, error: accounts.error };
  const account: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "eq", "neq", "or", "order", "limit", "update"]) account[method] = vi.fn(() => account);
  account.then = vi.fn((resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve));
  const scans: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "in", "order", "limit"]) scans[method] = vi.fn(() => scans);
  scans.maybeSingle = vi.fn(() => Promise.resolve({ data: scan, error: null }));
  const from = vi.fn((table: string) => (table === "email_accounts" ? account : scans));
  m.db.mockReturnValue({ from });
  return { account, scans, from };
}
beforeEach(() => { m.db.mockReset(); m.sync.mockReset(); m.scan.mockReset(); });

describe("runMailSyncStep", () => {
  it("makes an account due again at once when its pass left mail waiting", async () => {
    const { account } = tables([{ id: "account", user_id: "owner" }]);
    m.sync.mockResolvedValue({ imported: 100, more: true });
    await runMailSyncStep(on, now);
    // Due again at the next step's cutoff, yet still a recorded sync rather than "Not recorded".
    expect(account.update).toHaveBeenCalledWith({ last_sync_at: "2026-11-19T09:59:00.000Z" });
  });

  it("leaves a caught-up account to its usual turn", async () => {
    const { account } = tables([{ id: "account", user_id: "owner" }]);
    m.sync.mockResolvedValue({ imported: 0, more: false });
    await runMailSyncStep(on, now);
    expect(account.update).not.toHaveBeenCalled();
  });

  it("does nothing while the rollout is disabled", async () => {
    expect(await runMailSyncStep({ ALBARQUE_MULTI_ACCOUNT_EMAIL: "false" }, now)).toEqual({ enabled: false });
    expect(m.db).not.toHaveBeenCalled();
  });

  it("syncs the most overdue connected mailbox for its owner", async () => {
    const { account } = tables([{ id: "account", user_id: "owner" }]);
    m.sync.mockResolvedValue({ imported: 2 });
    expect(await runMailSyncStep(on, now)).toEqual({ enabled: true, results: [{ id: "account", imported: 2 }] });
    expect(m.sync).toHaveBeenCalledExactlyOnceWith("owner", "account");
    expect(account.or).toHaveBeenCalledWith("last_sync_at.is.null,last_sync_at.lte.2026-11-19T09:59:00.000Z");
    expect(account.or).toHaveBeenCalledWith("retry_at.is.null,retry_at.lte.2026-11-19T10:00:00.000Z");
    expect(account.neq).toHaveBeenCalledWith("transport", "legacy_smtp");
    expect(account.limit).toHaveBeenCalledWith(1);
    expect(account.eq).not.toHaveBeenCalledWith("provider", "gmail");
  });

  it("limits selection to Gmail unless additional providers are enabled", async () => {
    const { account } = tables([]);
    await runMailSyncStep({ ALBARQUE_MULTI_ACCOUNT_EMAIL: "true" }, now);
    expect(account.eq).toHaveBeenCalledWith("provider", "gmail");
  });

  it("reports a mailbox failure without disclosing it and without throwing", async () => {
    tables([{ id: "account", user_id: "owner" }]);
    m.sync.mockRejectedValue(new Error("imap password rejected"));
    const step = await runMailSyncStep(on, now);
    expect(step).toEqual({ enabled: true, results: [{ id: "account", error: "retry_or_reconnect" }] });
  });

  it("advances one mailing-list scan only when no mailbox is due", async () => {
    tables([], { user_id: "owner", account_id: "listed" });
    m.scan.mockResolvedValue({ scanned: 40 });
    expect(await runMailSyncStep(on, now)).toEqual({ enabled: true, results: [{ id: "listed", scanned: 40 }] });
    expect(m.sync).not.toHaveBeenCalled();
    tables([{ id: "account", user_id: "owner" }], { user_id: "owner", account_id: "listed" });
    m.sync.mockResolvedValue({ imported: 0 }); m.scan.mockClear();
    await runMailSyncStep(on, now);
    expect(m.scan).not.toHaveBeenCalled();
  });

  it("reports a failed scan and an empty queue", async () => {
    tables([], { user_id: "owner", account_id: "listed" });
    m.scan.mockRejectedValue(new Error("Account is busy"));
    expect(await runMailSyncStep(on, now)).toEqual({ enabled: true, results: [{ id: "listed", error: "retry_or_reconnect" }] });
    tables([]);
    expect(await runMailSyncStep(on, now)).toEqual({ enabled: true, results: [] });
  });

  it("throws a coded error when due mailboxes cannot be selected", async () => {
    tables({ error: { message: "private database detail" } });
    await expect(runMailSyncStep(on, now)).rejects.toThrow("MAIL_SYNC_SELECTION_UNAVAILABLE");
  });

  it("queries up to batchSize due mailboxes and syncs them concurrently", async () => {
    const { account } = tables([
      { id: "acc-1", user_id: "u1" },
      { id: "acc-2", user_id: "u2" },
    ]);
    let inFlight = 0, maxInFlight = 0;
    m.sync.mockImplementation(async (_userId: string, accountId: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      if (accountId === "acc-2") throw new Error("transient error");
      return { imported: 1 };
    });
    const step = await runMailSyncStep(on, now, 10);
    expect(account.limit).toHaveBeenCalledWith(10);
    expect(maxInFlight).toBe(2);
    expect(step).toEqual({
      enabled: true,
      results: [
        { id: "acc-1", imported: 1 },
        { id: "acc-2", error: "retry_or_reconnect" },
      ],
    });
  });
});

describe("drainMailSync", () => {
  const steps = (...sequence: MailSyncStep[]) => { const step = vi.fn(async () => sequence.shift() ?? { enabled: true as const, results: [] }); return step; };
  const ok = (id: string): MailSyncStep => ({ enabled: true, results: [{ id, imported: 1 }] });
  const bad = (id: string): MailSyncStep => ({ enabled: true, results: [{ id, error: "retry_or_reconnect" }] });

  it("runs steps until the queue is empty", async () => {
    const step = steps(ok("a"), ok("b"));
    expect(await drainMailSync(undefined, step)).toEqual({ processed: 2, failed: 0 });
    expect(step).toHaveBeenCalledTimes(3);
  });

  it("stops at the step budget", async () => {
    const step = vi.fn(async () => ok("x" + step.mock.calls.length));
    expect(await drainMailSync(undefined, step, 20)).toEqual({ processed: 20, failed: 0 });
    expect(step).toHaveBeenCalledTimes(20);
  });

  it("keeps going past a failed mailbox but stops when it comes round again", async () => {
    const step = steps(bad("a"), ok("b"), bad("a"), ok("c"));
    expect(await drainMailSync(undefined, step)).toEqual({ processed: 2, failed: 1 });
    expect(step).toHaveBeenCalledTimes(3);
  });

  it("stops between steps when aborted", async () => {
    const controller = new AbortController();
    const step = vi.fn(async () => { controller.abort(); return ok("a"); });
    expect(await drainMailSync(controller.signal, step)).toEqual({ processed: 1, failed: 0 });
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("fails loudly when the rollout flag is off on the host", async () => {
    await expect(drainMailSync(undefined, steps({ enabled: false }))).rejects.toThrow("MAIL_SYNC_DISABLED");
  });

  it("drains past 20 steps until empty when maxSteps is omitted", async () => {
    let remaining = 25;
    const step = vi.fn(async (): Promise<MailSyncStep> => {
      if (remaining <= 0) return { enabled: true, results: [] };
      const id = `acc-${remaining--}`;
      return { enabled: true, results: [{ id, imported: 1 }] };
    });
    expect(await drainMailSync(undefined, step)).toEqual({ processed: 25, failed: 0 });
    expect(step).toHaveBeenCalledTimes(26);
  });
});
