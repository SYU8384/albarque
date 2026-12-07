import { describe, expect, it, vi } from "vitest";
import { generateDraftForEmailMessage } from "./email-drafts";
import { syncDraftFreshnessAfterTriage } from "./email-draft-freshness";

vi.mock("./email-drafts", () => ({
  generateDraftForEmailMessage: vi.fn().mockResolvedValue({ id: "draft-1" })
}));

type Rows = Record<string, Array<Record<string, unknown>>>;

function makeDb(rows: Rows) {
  return {
    rows,
    from: (table: string) => new FakeQuery(rows, table)
  };
}

class FakeQuery {
  private filters: Array<(row: Record<string, unknown>) => boolean> = [];
  private operation: "select" | "insert" | "update" = "select";
  private insertRows: Array<Record<string, unknown>> = [];
  private patch: Record<string, unknown> = {};
  private limitValue: number | null = null;
  private singleMode: "maybe" | null = null;
  private sort: { key: string; ascending: boolean } | null = null;

  constructor(private readonly rows: Rows, private readonly table: string) {}

  select() { return this; }
  eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
  neq(column: string, value: unknown) { this.filters.push((row) => row[column] !== value); return this; }
  in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this; }
  is(column: string, value: unknown) { this.filters.push((row) => (row[column] ?? null) === value); return this; }
  lt(column: string, value: unknown) { this.filters.push((row) => String(row[column] ?? "") < String(value)); return this; }
  limit(value: number) { this.limitValue = value; return this; }
  order(key: string, options?: { ascending?: boolean }) { this.sort = { key, ascending: options?.ascending !== false }; return this; }
  maybeSingle() { this.singleMode = "maybe"; return this; }
  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.operation = "insert";
    this.insertRows = Array.isArray(values) ? values : [values];
    return this;
  }
  update(patch: Record<string, unknown>) { this.operation = "update"; this.patch = patch; return this; }

  private matches() {
    return (this.rows[this.table] ?? []).filter((row) => this.filters.every((fn) => fn(row)));
  }

  async then<TResult>(
    resolve: (value: { data: unknown; error: null }) => TResult
  ): Promise<TResult> {
    if (this.operation === "insert") {
      this.rows[this.table] = [...(this.rows[this.table] ?? []), ...this.insertRows];
      return resolve({ data: this.insertRows, error: null });
    }
    if (this.operation === "update") {
      const matched = this.matches();
      for (const row of matched) Object.assign(row, this.patch);
      return resolve({ data: matched, error: null });
    }
    let matched = this.matches();
    if (this.sort) {
      const { key, ascending } = this.sort;
      matched = [...matched].sort((a, b) => {
        const av = String(a[key] ?? "");
        const bv = String(b[key] ?? "");
        return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    if (this.limitValue !== null) matched = matched.slice(0, this.limitValue);
    if (this.singleMode === "maybe") return resolve({ data: matched[0] ?? null, error: null });
    return resolve({ data: matched, error: null });
  }
}

const baseMessage = {
  id: "message-1",
  user_id: "user-1",
  gmail_thread_id: "thread-1",
  received_at: "2026-08-23T08:00:00.000Z",
  triage_queue: "needs_reply",
  triage_disposition: "inbox"
};

describe("syncDraftFreshnessAfterTriage", () => {
  it("does not draft or enqueue for an actionable message without a user request", async () => {
    const db = makeDb({ email_messages: [baseMessage], email_drafts: [], email_action_jobs: [] });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_action_jobs).toHaveLength(0);
    expect(generateDraftForEmailMessage).not.toHaveBeenCalled();
  });

  it("does not enqueue when a visible draft already exists", async () => {
    const db = makeDb({
      email_messages: [baseMessage],
      email_drafts: [{ id: "draft-1", user_id: "user-1", message_id: "message-1", draft_kind: "reply", state: "draft" }],
      email_action_jobs: []
    });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_action_jobs).toHaveLength(0);
  });

  it("does not enqueue when a reply job is already queued", async () => {
    const db = makeDb({
      email_messages: [baseMessage],
      email_drafts: [],
      email_action_jobs: [{ id: "job-1", user_id: "user-1", message_id: "message-1", action_type: "reply", status: "queued" }]
    });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_action_jobs).toHaveLength(1);
  });

  it("marks the message's open drafts stale when it leaves the actionable queues", async () => {
    const db = makeDb({
      email_messages: [{ ...baseMessage, triage_queue: "fyi" }],
      email_drafts: [
        { id: "draft-1", user_id: "user-1", message_id: "message-1", state: "draft", stale_at: null },
        { id: "draft-2", user_id: "user-1", message_id: "message-1", state: "sent", stale_at: null }
      ],
      email_action_jobs: []
    });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_drafts[0].stale_reason).toBe("queue_change");
    expect(db.rows.email_drafts[0].stale_at).toBeTruthy();
    expect(db.rows.email_drafts[1].stale_at).toBeNull();
    expect(db.rows.email_action_jobs).toHaveLength(0);
  });

  it("marks older thread drafts stale when a newer actionable message arrives", async () => {
    const db = makeDb({
      email_messages: [
        baseMessage,
        { ...baseMessage, id: "message-0", received_at: "2026-08-22T08:00:00.000Z" }
      ],
      email_drafts: [
        { id: "draft-old", user_id: "user-1", message_id: "message-0", state: "draft", stale_at: null }
      ],
      email_action_jobs: []
    });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_drafts[0].stale_reason).toBe("thread_reply");
    expect(db.rows.email_action_jobs).toHaveLength(0);
  });

  it("ignores non-actionable dispositions without drafting", async () => {
    const db = makeDb({
      email_messages: [{ ...baseMessage, triage_disposition: "archived" }],
      email_drafts: [],
      email_action_jobs: []
    });

    await syncDraftFreshnessAfterTriage("user-1", "message-1", db as never);

    expect(db.rows.email_action_jobs).toHaveLength(0);
  });
});
