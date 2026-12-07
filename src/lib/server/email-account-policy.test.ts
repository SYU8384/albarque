import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertEmailAutomationCurrent, canAutomateEmail, withEmailAutomation } from "./email-account-policy";

function fixture() {
  const account = { id: "account-1", status: "connected", enabled: true, ai_enabled: true, learning_source_enabled: true, automation_revision: 0, automation_since: null as string | null };
  const message = { account_id: account.id, provider: "gmail", processed_at: "2026-10-19T10:00:00Z" };
  const filters: Array<[string, unknown]> = [];
  const db = { from: vi.fn((table: string) => {
    const query = { select: () => query, eq: (key: string, value: unknown) => { filters.push([key, value]); return query; }, not: () => query, maybeSingle: async () => ({ data: table === "email_messages" ? message : account, error: null }) };
    return query;
  }) };
  return { account, message, filters, db };
}
describe("account automatic assistance boundary", () => {
  beforeEach(() => vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"));
  afterEach(() => vi.unstubAllEnvs());
  it.each(["email_messages", "email_accounts"])("propagates a failed %s lookup for job retry", async table => {
    const { db } = fixture();
    const from = db.from.getMockImplementation()!;
    db.from.mockImplementation(name => {
      const query = from(name);
      if (name === table) Object.assign(query, { maybeSingle: async () => ({ error: { message: "temporarily unavailable" } }) });
      return query;
    });
    const model = vi.fn();
    await expect(withEmailAutomation("owner", "message-1", undefined, db as never, model)).rejects.toThrow("temporarily unavailable");
    expect(model).not.toHaveBeenCalled();
  });
  it.each(["enabled", "ai_enabled"] as const)("does not start queued AI when %s is off", async field => {
    const { account, db } = fixture(); account[field] = false;
    const model = vi.fn();
    await withEmailAutomation("owner", "message-1", undefined, db as never, model);
    expect(model).not.toHaveBeenCalled();
  });
  it("rejects stale model results after off/on even when assistance is enabled again", async () => {
    const { account, db } = fixture();
    const write = vi.fn();
    await withEmailAutomation("owner", "message-1", undefined, db as never, async () => {
      await assertEmailAutomationCurrent();
      account.automation_revision += 2;
      await assertEmailAutomationCurrent();
      write();
    });
    expect(write).not.toHaveBeenCalled();
  });
  it("does not catch up old saved messages after re-enabling", async () => {
    const { account, db } = fixture(); account.automation_since = "2026-10-19T11:00:00Z";
    expect(await canAutomateEmail("owner", "message-1", db as never, "2026-10-19T12:00:00Z")).toBe(false);
  });
  it("does not analyze an old provider backlog imported after resume", async () => {
    const { account, message, db } = fixture(); account.automation_since = "2026-10-19T11:00:00Z";
    Object.assign(message, { processed_at: "2026-10-19T12:00:00Z", received_at: "2026-10-19T09:00:00Z" });
    expect(await canAutomateEmail("owner", "message-1", db as never)).toBe(false);
  });
  it("keeps explicit requests outside the automatic scope", async () => {
    await expect(assertEmailAutomationCurrent()).resolves.toBeUndefined();
  });
  it("owner-scopes both message and account lookup and separately checks learning opt-in", async () => {
    const { account, db, filters } = fixture(); account.learning_source_enabled = false;
    expect(await canAutomateEmail("owner", "message-1", db as never)).toBe(true);
    expect(await canAutomateEmail("owner", "message-1", db as never, undefined, true)).toBe(false);
    expect(filters.filter(([key, value]) => key === "user_id" && value === "owner")).toHaveLength(4);
  });
  it("uses the canonical processed timestamp for opted-in message eligibility",async()=>{
    const account=fixture().account;
    const message={account_id:account.id,provider:"gmail",processed_at:"2026-10-19T12:00:00Z",received_at:"2026-10-19T12:00:00Z"};
    const db={from:(table:string)=>{let columns="";const query={select:(value:string)=>{columns=value;return query;},eq:()=>query,not:()=>query,maybeSingle:async()=>table==="email_messages"&&columns.split(",").includes("created_at")?{data:null,error:{message:"column email_messages.created_at does not exist"}}:{data:table==="email_messages"?message:account,error:null}};return query;}};
    expect(await canAutomateEmail("owner","message-1",db as never)).toBe(true);
  });

  describe("owner-requested recent-mail sorting", () => {
    function old() {
      const f = fixture();
      f.account.automation_since = "2026-11-21T10:00:00Z";
      Object.assign(f.message, { processed_at: "2026-11-21T10:05:00Z", received_at: "2026-11-19T09:00:00Z" });
      const grant = { requestId: "request-1", accountId: f.account.id, revision: 0, from: "2026-11-14T10:00:00Z", through: "2026-11-21T10:00:00Z" } as Record<string, unknown> | null;
      const rpc = vi.fn(async () => ({ data: grant, error: null }));
      return { ...f, grant, rpc, db: { ...f.db, rpc } };
    }
    it("lets a granted job past the epoch only for an in-window message", async () => {
      const { db, rpc } = old();
      const model = vi.fn(async () => { await assertEmailAutomationCurrent(); return true; });
      expect(await withEmailAutomation("owner", "message-1", "2026-11-21T10:06:00Z", db as never, model, { recentTriage: true })).toBe(true);
      expect(rpc).toHaveBeenCalledWith("om_recent_triage_grant", { p_user: "owner", p_message: "message-1" });
    });
    it("never uses the grant for ordinary jobs", async () => {
      const { db, rpc } = old();
      const model = vi.fn();
      await withEmailAutomation("owner", "message-1", "2026-11-21T10:06:00Z", db as never, model);
      expect(model).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });
    it.each([
      ["a stale revision", (g: Record<string, unknown>) => { g.revision = 1; }],
      ["another account", (g: Record<string, unknown>) => { g.accountId = "account-2"; }],
      ["a message outside the window", (g: Record<string, unknown>) => { g.from = "2026-11-20T00:00:00Z"; }],
    ])("rejects a grant for %s", async (_name, change) => {
      const { db, grant } = old();
      change(grant!);
      const model = vi.fn();
      await withEmailAutomation("owner", "message-1", undefined, db as never, model, { recentTriage: true });
      expect(model).not.toHaveBeenCalled();
    });
    it("rejects when no request covers the message", async () => {
      const { db, rpc } = old();
      rpc.mockResolvedValue({ data: null, error: null });
      const model = vi.fn();
      await withEmailAutomation("owner", "message-1", undefined, db as never, model, { recentTriage: true });
      expect(model).not.toHaveBeenCalled();
    });
    it("still stops when Automatic AI is turned off mid-run", async () => {
      const { db, account } = old();
      const write = vi.fn();
      await withEmailAutomation("owner", "message-1", undefined, db as never, async () => {
        account.ai_enabled = false;
        await assertEmailAutomationCurrent();
        write();
      }, { recentTriage: true });
      expect(write).not.toHaveBeenCalled();
    });
  });
});
