import { describe, expect, it } from "vitest";
import { listEmailReplyPackets } from "./email-approvals-source";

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
  private sort: { key: string; ascending: boolean } | null = null;
  private notFilters: Array<(row: Record<string, unknown>) => boolean> = [];
  private inValues: Record<string, unknown[] | null> = {};

  constructor(private readonly rows: Rows, private readonly table: string) {}

  select() { return this; }
  eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
  neq(column: string, value: unknown) { this.filters.push((row) => row[column] !== value); return this; }
  in(column: string, values: unknown[]) { this.inValues[column] = values; return this; }
  is(column: string, value: unknown) { this.filters.push((row) => (row[column] ?? null) === value); return this; }
  not(column: string, _op: string, value: unknown) {
    this.notFilters.push((row) => (row[column] ?? null) !== value);
    return this;
  }
  limit(value: number) { this.limitValue = value; return this; }
  order(key: string, options?: { ascending?: boolean }) {
    this.sort = { key, ascending: options?.ascending !== false };
    return this;
  }

  private matches() {
    const inValues = this.inValues;
    const out = (this.rows[this.table] ?? []).filter((row) => {
      for (const fn of this.filters) if (!fn(row)) return false;
      for (const [column, allowed] of Object.entries(inValues)) {
        if (!allowed) continue;
        if (!allowed.includes(row[column])) return false;
      }
      for (const fn of this.notFilters) if (!fn(row)) return false;
      return true;
    });
    return out;
  }

  async then<TResult>(
    resolve: (value: { data: unknown; error: null }) => TResult
  ): Promise<TResult> {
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
    if (this.operation === "insert") {
      this.rows[this.table] = [...(this.rows[this.table] ?? []), ...this.insertRows];
      return resolve({ data: this.insertRows, error: null });
    }
    if (this.operation === "update") {
      const matchedRows = this.matches();
      for (const row of matchedRows) Object.assign(row, this.patch);
      return resolve({ data: matchedRows, error: null });
    }
    return resolve({ data: matched, error: null });
  }
}

const message = (overrides: Record<string, unknown> = {}) => ({
  id: "message-1",
  user_id: "user-1",
  subject: "Re: 大学院",
  sender: "何若 <ruohale@gmail.com>",
  received_at: "2026-08-23T08:00:00.000Z",
  triage_queue: "needs_reply",
  triage_priority: "high",
  triage_summary: "Direct reply about graduate-school advisor.",
  triage_suggested_action: "Review and reply",
  ...overrides
});

const draft = (overrides: Record<string, unknown> = {}) => ({
  id: "draft-1",
  user_id: "user-1",
  message_id: "message-1",
  draft_kind: "reply",
  state: "draft",
  revision_count: 2,
  updated_at: "2026-08-23T08:30:00.000Z",
  subject: "Re: 大学院",
  suggested_reply: "何様\nご返信ありがとうございます。\n",
  summary: "Direct reply about graduate-school advisor.",
  action_items: ["Reply with your decision"],
  stale_reason: null,
  stale_at: null,
  ...overrides
});

describe("listEmailReplyPackets", () => {
  it("returns a packet for an actionable message with a draft", async () => {
    const db = makeDb({
      email_messages: [message()],
      email_drafts: [draft()],
      workspace_object_source_refs: []
    });

    const packets = await listEmailReplyPackets("user-1", db as never);

    expect(packets).toHaveLength(1);
    expect(packets[0]).toMatchObject({
      id: "draft-1",
      messageId: "message-1",
      fromEmail: "ruohale@gmail.com",
      triageQueue: "needs_reply",
      actionItems: ["Reply with your decision"],
      draft: { state: "draft", revisionCount: 2, staleReason: null }
    });
  });

  it("extracts the email address from a name-plus-address sender", async () => {
    const db = makeDb({
      email_messages: [message({ sender: '"Ruo Hale" <ruohale@gmail.com>' })],
      email_drafts: [draft()],
      workspace_object_source_refs: []
    });
    const [packet] = await listEmailReplyPackets("user-1", db as never);
    expect(packet.fromEmail).toBe("ruohale@gmail.com");
  });

  it("includes sibling packet ids from workspace_object_source_refs", async () => {
    const db = makeDb({
      email_messages: [message()],
      email_drafts: [draft()],
      workspace_object_source_refs: [
        { user_id: "user-1", email_message_id: "message-1", proposal_batch_id: "batch-1", relation: "evidence", object_type: "task" }
      ]
    });
    const [packet] = await listEmailReplyPackets("user-1", db as never);
    expect(packet.siblingPacketIds).toEqual(["batch-1"]);
  });

  it("marks stale draft fields when the row carries them", async () => {
    const db = makeDb({
      email_messages: [message()],
      email_drafts: [draft({ stale_reason: "thread_reply", stale_at: "2026-08-23T09:30:00.000Z" })],
      workspace_object_source_refs: []
    });
    const [packet] = await listEmailReplyPackets("user-1", db as never);
    expect(packet.draft.staleReason).toBe("thread_reply");
    expect(packet.draft.staleAt).toBe("2026-08-23T09:30:00.000Z");
  });

  it("skips messages without an open draft", async () => {
    const db = makeDb({
      email_messages: [message(), message({ id: "message-2" })],
      email_drafts: [draft()],
      workspace_object_source_refs: []
    });
    const packets = await listEmailReplyPackets("user-1", db as never);
    expect(packets).toHaveLength(1);
    expect(packets[0].messageId).toBe("message-1");
  });
});