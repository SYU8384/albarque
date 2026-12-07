import { beforeEach, describe, expect, it, vi } from "vitest";

const createSupabaseAdminMock = vi.hoisted(() => vi.fn());
const getGoogleTasksAccessTokenMock = vi.hoisted(() => vi.fn());
const getGoogleCalendarAccessTokenMock = vi.hoisted(() => vi.fn());
const deleteAlbarqueCalendarItemFromGoogleMock = vi.hoisted(() => vi.fn());
const syncAlbarqueCalendarItemToGoogleMock = vi.hoisted(() => vi.fn());
const deleteGoogleCalendarEventMock = vi.hoisted(() => vi.fn());

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: createSupabaseAdminMock }));
vi.mock("./calendar-connector", () => ({
  getGoogleTasksAccessToken: getGoogleTasksAccessTokenMock,
  getGoogleCalendarAccessToken: getGoogleCalendarAccessTokenMock
}));
vi.mock("./google-calendar", () => ({
  deleteAlbarqueCalendarItemFromGoogle: deleteAlbarqueCalendarItemFromGoogleMock,
  syncAlbarqueCalendarItemToGoogle: syncAlbarqueCalendarItemToGoogleMock,
  deleteGoogleCalendarEvent: deleteGoogleCalendarEventMock
}));

import {
  processCalendarDeleteOutbox,
  reconcileLinkedGoogleTasks,
  syncAlbarqueTaskToGoogle,
  syncWorkspaceTaskCalendarProjections
} from "./task-integrations";

type Row = Record<string, unknown>;

function createFakeDb(initial: Record<string, Row[]>) {
  const tables = new Map(Object.entries(initial).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));
  const ensure = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };

  function run(table: string, state: { filters: Array<(row: Row) => boolean>; limitValue?: number; orderBy?: string }) {
    const rows = ensure(table);
    let matched = rows.filter((row) => state.filters.every((filter) => filter(row)));
    if (state.orderBy) matched = matched.slice().sort((a, b) => String(a[state.orderBy!]).localeCompare(String(b[state.orderBy!])));
    if (state.limitValue != null) matched = matched.slice(0, state.limitValue);
    return matched;
  }

  function builder(table: string) {
    const state: {
      filters: Array<(row: Row) => boolean>;
      limitValue?: number;
      orderBy?: string;
      op?: { type: "update"; patch: Row } | { type: "delete" };
    } = { filters: [] };
    const api: Record<string, unknown> = {};
    api.select = () => api;
    api.eq = (col: string, value: unknown) => { state.filters.push((row) => row[col] === value); return api; };
    api.not = (col: string, op: string, value: unknown) => {
      state.filters.push((row) => op === "is" && value === null ? row[col] != null : true);
      return api;
    };
    api.order = (col: string) => { state.orderBy = col; return api; };
    api.limit = (value: number) => { state.limitValue = value; return api; };
    api.maybeSingle = async () => ({ data: run(table, state)[0] ?? null, error: null });
    api.single = async () => {
      const found = run(table, state)[0];
      return found ? { data: found, error: null } : { data: null, error: { message: "not found" } };
    };
    api.update = (patch: Row) => { state.op = { type: "update", patch }; return api; };
    api.insert = (row: Row) => {
      const rows = ensure(table);
      const stored = { id: row.id ?? `id-${rows.length + 1}`, ...row };
      rows.push(stored);
      return {
        select: () => ({ single: async () => ({ data: stored, error: null }) }),
        then: (resolve: (value: { error: null }) => unknown) => Promise.resolve({ error: null as null }).then(resolve)
      };
    };
    api.upsert = (row: Row, options?: { onConflict?: string }) => {
      const keys = (options?.onConflict ?? "id").split(",");
      const rows = ensure(table);
      const existing = rows.find((candidate) => keys.every((key) => candidate[key] === row[key]));
      if (existing) Object.assign(existing, row);
      else rows.push({ id: row.id ?? `id-${rows.length + 1}`, ...row });
      return Promise.resolve({ error: null });
    };
    api.delete = () => { state.op = { type: "delete" }; return api; };
    api.then = (resolve: (value: { data?: Row[]; error: null }) => unknown) => {
      if (state.op?.type === "update") {
        for (const row of run(table, state)) Object.assign(row, state.op.patch);
        return Promise.resolve({ error: null as null }).then(resolve);
      }
      if (state.op?.type === "delete") {
        const rows = ensure(table);
        const doomed = new Set(run(table, state));
        tables.set(table, rows.filter((row) => !doomed.has(row)));
        return Promise.resolve({ error: null as null }).then(resolve);
      }
      return Promise.resolve({ data: run(table, state), error: null as null }).then(resolve);
    };
    return api;
  }

  return {
    db: { from: (table: string) => builder(table) },
    table(name: string) {
      return tables.get(name)!;
    }
  };
}

function fetchSequence(steps: Array<{ status?: number; body?: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const step = steps.shift() ?? { status: 200, body: {} };
    return {
      ok: (step.status ?? 200) >= 200 && (step.status ?? 200) < 300,
      status: step.status ?? 200,
      json: async () => step.body ?? {}
    } as Response;
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

const baseTask = {
  id: "task-1",
  user_id: "user-1",
  title: "Send contract",
  status: "open",
  due_at: null,
  deadline_at: null,
  deadline_date: "2026-09-10",
  scheduled_start_at: null,
  scheduled_end_at: null,
  category_key: "work",
  calendar_item_id: null,
  google_task_id: null,
  google_synced_title: null,
  google_synced_status: null,
  google_synced_due: null,
  google_task_updated_at: null,
  completed_at: null
};

beforeEach(() => {
  vi.clearAllMocks();
  getGoogleTasksAccessTokenMock.mockResolvedValue("tasks-token");
  getGoogleCalendarAccessTokenMock.mockResolvedValue("calendar-token");
  syncAlbarqueCalendarItemToGoogleMock.mockResolvedValue({ status: "synced" });
  deleteAlbarqueCalendarItemFromGoogleMock.mockResolvedValue({ status: "deleted" });
  deleteGoogleCalendarEventMock.mockResolvedValue({ status: "deleted" });
});

describe("syncAlbarqueTaskToGoogle", () => {
  it("sends the exact civil due date and persists the snapshot with Google's update marker", async () => {
    const fake = createFakeDb({ workspace_tasks: [{ ...baseTask }] });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    const calls = fetchSequence([{ body: { id: "g-1", updated: "2026-09-04T10:00:00.000Z" } }]);

    const result = await syncAlbarqueTaskToGoogle("user-1", "task-1");

    expect(result).toEqual({ status: "synced" });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      title: "Send contract",
      status: "needsAction",
      due: "2026-09-10T00:00:00.000Z"
    });
    const stored = fake.table("workspace_tasks")[0]!;
    expect(stored.google_task_id).toBe("g-1");
    expect(stored.google_synced_title).toBe("Send contract");
    expect(stored.google_synced_status).toBe("open");
    expect(stored.google_synced_due).toBe("2026-09-10");
    expect(stored.google_task_updated_at).toBe("2026-09-04T10:00:00.000Z");
  });

  it("sends no due value for undated tasks and completes done tasks", async () => {
    const fake = createFakeDb({ workspace_tasks: [{ ...baseTask, deadline_date: null, status: "done", google_task_id: "g-1" }] });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    const calls = fetchSequence([{ body: { id: "g-1", updated: "2026-09-04T10:00:00.000Z" } }]);

    await syncAlbarqueTaskToGoogle("user-1", "task-1");

    expect(calls[0]?.init?.method).toBe("PATCH");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ title: "Send contract", status: "completed", due: null });
  });

  it("re-creates the Google Task when the remote copy is gone", async () => {
    const fake = createFakeDb({ workspace_tasks: [{ ...baseTask, google_task_id: "g-gone" }] });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    const calls = fetchSequence([
      { status: 404 },
      { body: { id: "g-new", updated: "2026-09-04T11:00:00.000Z" } }
    ]);

    const result = await syncAlbarqueTaskToGoogle("user-1", "task-1");

    expect(result).toEqual({ status: "recreated" });
    expect(calls.map((call) => call.init?.method)).toEqual(["PATCH", "POST"]);
    expect(fake.table("workspace_tasks")[0]?.google_task_id).toBe("g-new");
  });

  it("deletes the Google Task and clears the link for dismissed tasks", async () => {
    const fake = createFakeDb({ workspace_tasks: [{ ...baseTask, status: "dismissed", google_task_id: "g-1" }] });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    const calls = fetchSequence([{ status: 200 }]);

    const result = await syncAlbarqueTaskToGoogle("user-1", "task-1");

    expect(result).toEqual({ status: "deleted" });
    expect(calls[0]?.init?.method).toBe("DELETE");
    const stored = fake.table("workspace_tasks")[0]!;
    expect(stored.google_task_id).toBeNull();
    expect(stored.google_synced_title).toBeNull();
  });
});

describe("reconcileLinkedGoogleTasks", () => {
  function linkedTask(overrides: Row = {}) {
    return {
      ...baseTask,
      google_task_id: "g-1",
      google_synced_title: "Send contract",
      google_synced_status: "open",
      google_synced_due: "2026-09-10",
      google_task_updated_at: "2026-09-04T09:00:00.000Z",
      ...overrides
    };
  }

  it("imports a remote title change when the local field still matches the snapshot", async () => {
    const fake = createFakeDb({
      workspace_tasks: [linkedTask()],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    fetchSequence([{ body: { id: "g-1", title: "Send amended contract", status: "needsAction", due: "2026-09-10T00:00:00.000Z", updated: "2026-09-04T12:00:00.000Z" } }]);

    const result = await reconcileLinkedGoogleTasks();

    expect(result.results[0]?.status).toBe("reconciled");
    expect(fake.table("workspace_tasks")[0]?.title).toBe("Send amended contract");
    expect(fake.table("workspace_tasks")[0]?.google_synced_title).toBe("Send amended contract");
  });

  it("keeps the local edit and overwrites Google when both sides changed", async () => {
    const fake = createFakeDb({
      workspace_tasks: [linkedTask({ title: "Send the local rename" })],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    const calls = fetchSequence([
      { body: { id: "g-1", title: "Send amended contract", status: "needsAction", due: "2026-09-10T00:00:00.000Z", updated: "2026-09-04T12:00:00.000Z" } },
      { body: { id: "g-1", updated: "2026-09-04T12:30:00.000Z" } }
    ]);

    const result = await reconcileLinkedGoogleTasks();

    expect(result.results[0]?.status).toBe("local_wins");
    expect(fake.table("workspace_tasks")[0]?.title).toBe("Send the local rename");
    const push = calls.find((call) => call.init?.method === "PATCH");
    expect(JSON.parse(String(push?.init?.body)).title).toBe("Send the local rename");
  });

  it("imports a remote due change without destroying a local deadline time", async () => {
    const fake = createFakeDb({
      workspace_tasks: [linkedTask({ deadline_at: "2026-09-10T08:00:00.000Z" })],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    fetchSequence([{ body: { id: "g-1", title: "Send contract", status: "needsAction", due: "2026-09-12T00:00:00.000Z", updated: "2026-09-04T12:00:00.000Z" } }]);

    await reconcileLinkedGoogleTasks();

    const stored = fake.table("workspace_tasks")[0]!;
    expect(stored.deadline_date).toBe("2026-09-12");
    expect(stored.deadline_at).toBe("2026-09-10T08:00:00.000Z");
  });

  it("imports remote completion and re-creation after a remote delete", async () => {
    const completing = createFakeDb({
      workspace_tasks: [linkedTask()],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(completing.db);
    fetchSequence([{ body: { id: "g-1", title: "Send contract", status: "completed", due: "2026-09-10T00:00:00.000Z", updated: "2026-09-04T12:00:00.000Z" } }]);
    await reconcileLinkedGoogleTasks();
    const completed = completing.table("workspace_tasks")[0]!;
    expect(completed.status).toBe("done");
    expect(completed.completed_at).toBeTruthy();

    const deleted = createFakeDb({
      workspace_tasks: [linkedTask()],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(deleted.db);
    const calls = fetchSequence([
      { status: 404 },
      { body: { id: "g-new", updated: "2026-09-04T12:30:00.000Z" } }
    ]);
    const result = await reconcileLinkedGoogleTasks();
    expect(result.results[0]?.status).toBe("recreated");
    expect(calls.some((call) => call.init?.method === "POST")).toBe(true);
    expect(deleted.table("workspace_tasks")[0]?.google_task_id).toBe("g-new");
  });

  it("skips tasks whose remote update marker has not moved", async () => {
    const fake = createFakeDb({
      workspace_tasks: [linkedTask()],
      workspace_task_calendar_links: [],
      workspace_task_categories: []
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);
    fetchSequence([{ body: { id: "g-1", title: "Remote rewrite", status: "completed", updated: "2026-09-04T09:00:00.000Z" } }]);

    const result = await reconcileLinkedGoogleTasks();

    expect(result.results[0]?.status).toBe("unchanged");
    expect(fake.table("workspace_tasks")[0]?.title).toBe("Send contract");
    expect(fake.table("workspace_tasks")[0]?.status).toBe("open");
  });
});

describe("calendar delete outbox", () => {
  it("queues a failed Google Calendar delete and still removes the local projection", async () => {
    deleteAlbarqueCalendarItemFromGoogleMock.mockRejectedValue(new Error("HTTP 500"));
    const fake = createFakeDb({
      workspace_tasks: [{ ...baseTask, status: "dismissed", calendar_item_id: "cal-1" }],
      workspace_task_calendar_links: [{ id: "link-1", user_id: "user-1", task_id: "task-1", calendar_item_id: "cal-1", kind: "deadline" }],
      workspace_calendar_items: [{ id: "cal-1", user_id: "user-1", external_event_id: "g-event-1" }],
      workspace_task_categories: [],
      workspace_task_calendar_delete_outbox: []
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);

    const result = await syncWorkspaceTaskCalendarProjections("user-1", "task-1");

    expect(result.status).toBe("cleared");
    expect(fake.table("workspace_calendar_items")).toHaveLength(0);
    expect(fake.table("workspace_task_calendar_links")).toHaveLength(0);
    expect(fake.table("workspace_task_calendar_delete_outbox")[0]?.google_event_id).toBe("g-event-1");
  });

  it("retries queued deletes and clears them on success", async () => {
    const fake = createFakeDb({
      workspace_task_calendar_delete_outbox: [
        { id: "out-1", user_id: "user-1", google_event_id: "g-event-1", attempts: 0 }
      ]
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);

    const result = await processCalendarDeleteOutbox();

    expect(deleteGoogleCalendarEventMock).toHaveBeenCalledWith("user-1", "g-event-1");
    expect(result.results[0]?.status).toBe("deleted");
    expect(fake.table("workspace_task_calendar_delete_outbox")).toHaveLength(0);
  });

  it("records failed retries without dropping the entry", async () => {
    deleteGoogleCalendarEventMock.mockRejectedValue(new Error("HTTP 503"));
    const fake = createFakeDb({
      workspace_task_calendar_delete_outbox: [
        { id: "out-1", user_id: "user-1", google_event_id: "g-event-1", attempts: 1 }
      ]
    });
    createSupabaseAdminMock.mockReturnValue(fake.db);

    const result = await processCalendarDeleteOutbox();

    expect(result.results[0]?.status).toBe("failed");
    const stored = fake.table("workspace_task_calendar_delete_outbox")[0]!;
    expect(stored.attempts).toBe(2);
    expect(stored.last_error).toBe("HTTP 503");
  });
});
