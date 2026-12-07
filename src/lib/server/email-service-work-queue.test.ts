import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operations: [] as Array<{ method: string; args: unknown[] }>,
  currentRow: null as Record<string, unknown> | null
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => {
    const builder: Record<string, unknown> = {};
    for (const method of ["update", "eq", "in", "is", "not", "contains", "or", "select", "order", "limit", "range"]) {
      builder[method] = (...args: unknown[]) => {
        mocks.operations.push({ method, args });
        return builder;
      };
    }
    builder.maybeSingle = () => Promise.resolve({ data: mocks.currentRow, error: null });
    builder.single = () => Promise.resolve({ data: mocks.currentRow, error: null });
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
    return {
      from: (table: string) => {
        mocks.operations.push({ method: "from", args: [table] });
        return builder;
      },
      rpc: (fn: string, args: unknown) => {
        mocks.operations.push({ method: "rpc", args: [fn, args] });
        return builder;
      }
    };
  }
}));

import { applyEmailMessageCommand, buildEmailMessageWorkQueuePatch } from "./email-commands";
import { listInboxMessages } from "./email-inbox-projection";

function queueState(overrides = {}) {
  return { work_queue_status: null as string | null, ...overrides };
}

describe("buildEmailMessageWorkQueuePatch", () => {
  it("adds a message to the queue", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState(), "add_to_work_queue", "2026-07-19T00:00:00Z"))
      .toEqual({ work_queue_status: "active", work_queue_added_at: "2026-07-19T00:00:00Z", work_queue_added_by: "user", work_queue_done_at: null });
  });
  it("re-adds from done with a fresh timestamp", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "done" }), "add_to_work_queue", "2026-07-19T00:00:00Z"))
      .toMatchObject({ work_queue_status: "active", work_queue_done_at: null });
  });
  it("is idempotent for active/deferred", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "active" }), "add_to_work_queue")).toBeNull();
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "deferred" }), "add_to_work_queue")).toBeNull();
  });
  it("defers and reactivates", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "active" }), "defer_work_queue")).toEqual({ work_queue_status: "deferred" });
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "deferred" }), "reactivate_work_queue")).toEqual({ work_queue_status: "active" });
    expect(buildEmailMessageWorkQueuePatch(queueState(), "defer_work_queue")).toBeNull();
  });
  it("completes from active or deferred", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "active" }), "complete_work_queue", "2026-07-19T00:00:00Z"))
      .toEqual({ work_queue_status: "done", work_queue_done_at: "2026-07-19T00:00:00Z" });
    expect(buildEmailMessageWorkQueuePatch(queueState(), "complete_work_queue")).toBeNull();
  });
  it("removes all queue state", () => {
    expect(buildEmailMessageWorkQueuePatch(queueState({ work_queue_status: "deferred" }), "remove_from_work_queue"))
      .toEqual({ work_queue_status: null, work_queue_added_at: null, work_queue_added_by: null, work_queue_done_at: null });
    expect(buildEmailMessageWorkQueuePatch(queueState(), "remove_from_work_queue")).toBeNull();
  });
});

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "message-1",
    user_id: "tenant-1",
    sender: "Sender <sender@example.com>",
    recipients: ["manager@example.com"],
    subject: "Quarterly contract",
    message_id: "<m1@example.com>",
    references_header: [],
    attachment_summaries: [],
    received_at: "2026-07-18T12:00:00.000Z",
    work_queue_status: null,
    work_queue_added_at: null,
    work_queue_added_by: null,
    work_queue_done_at: null,
    ...overrides
  };
}

describe("applyEmailMessageCommand retired work queue commands", () => {
  beforeEach(() => {
    mocks.operations.length = 0;
    mocks.currentRow = null;
  });

  it("rejects add_to_work_queue without mutating the message", async () => {
    mocks.currentRow = messageRow();

    await expect(applyEmailMessageCommand("tenant-1", "message-1", { command: "add_to_work_queue" }))
      .rejects.toMatchObject({ name: "EmailServiceConflictError" });

    const updates = mocks.operations.filter((operation) => operation.method === "update");
    expect(updates).toHaveLength(0);
  });

  it("also rejects a retired command for an already queued message", async () => {
    mocks.currentRow = messageRow({ work_queue_status: "active", work_queue_added_at: "2026-07-18T00:00:00.000Z" });

    await expect(applyEmailMessageCommand("tenant-1", "message-1", { command: "add_to_work_queue" }))
      .rejects.toMatchObject({ name: "EmailServiceConflictError" });

    expect(mocks.operations.filter((operation) => operation.method === "update")).toHaveLength(0);
  });
});

describe("listInboxMessages work queue filter", () => {
  beforeEach(() => {
    mocks.operations.length = 0;
    mocks.currentRow = null;
  });

  it("filters work_queue=active messages by work_queue_status", async () => {
    await listInboxMessages("tenant-1", { workflows: ["suggestions"], workQueue: "active" });

    expect(mocks.operations).toContainEqual({ method: "eq", args: ["work_queue_status", "active"] });
  });
});
