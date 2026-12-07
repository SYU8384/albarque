import { beforeEach, describe, expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getWorkspaceForUser: vi.fn()
}));

vi.mock("./workspace-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspace-store")>();
  return { ...actual, getWorkspaceForUser: mocks.getWorkspaceForUser };
});

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: mocks.from })
}));

import { listProjectSummaries, listTasks, listTodayProjects, listRelationshipActivity } from "./workspace-domain-store";

function emptyQuery() {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    in: vi.fn(() => query),
    order: vi.fn(() => query),
    limit: vi.fn(() => query),
    then: (resolve: (value: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve)
  };
  return query;
}

describe("workspace domain reads", () => {
  beforeEach(() => {
    mocks.from.mockReset().mockImplementation(() => emptyQuery());
    mocks.getWorkspaceForUser.mockReset().mockResolvedValue({ ...initialWorkspace, tasks: [] });
  });

  it("lists tasks from bounded domain tables without hydrating the full workspace", async () => {
    await expect(listTasks("user-1")).resolves.toEqual([]);

    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([
      "workspace_tasks",
      "workspace_object_source_refs"
    ]);
  });

  it("reads Project attention with two owner-scoped queries and no workspace hydration", async () => {
    const queries: Array<{ table: string; query: ReturnType<typeof emptyQuery> }> = [];
    mocks.from.mockImplementation((table: string) => {
      const query = emptyQuery();
      if (table === "workspace_plans") query.then = (resolve) => Promise.resolve({ data: [{
        id: "project-1", title: "Research", kind: "other", status: "active", goal_ids: [], summary: "", updated_at: "2026-11-06T00:00:00Z"
      }], error: null }).then(resolve);
      queries.push({ table, query });
      return query;
    });

    const result = await listTodayProjects("user-1");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "project-1", handoff: null });

    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(queries.map(entry => entry.table)).toEqual(["workspace_plans", "workspace_project_milestones"]);
    for (const entry of queries) expect(entry.query.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(queries[0].query.in).toHaveBeenCalledWith("status", ["planned", "active"]);
    expect(queries[0].query.limit).toHaveBeenCalledWith(100);
    expect(queries[1].query.in).toHaveBeenCalledWith("project_id", ["project-1"]);
    expect(queries[1].query.in).toHaveBeenCalledWith("status", ["open", "in_progress"]);
  });
});

it("loads project rows without waiting for milestones, references, or correspondence payloads", async () => {
  const query = emptyQuery();
  query.then = resolve => Promise.resolve({ data: [{ id: "project-1", title: "Research", status: "active", summary: "Paper", updated_at: "2026-11-07T00:00:00Z" }], error: null }).then(resolve);
  mocks.from.mockReset().mockReturnValue(query);
  await expect(listProjectSummaries("user-1")).resolves.toEqual([{
    id: "project-1", title: "Research", status: "active", summary: "Paper", updatedAt: "2026-11-07T00:00:00Z"
  }]);
  expect(mocks.from.mock.calls).toEqual([["workspace_plans"]]);
  expect(query.select).toHaveBeenCalledWith("id,title,status,summary,updated_at");
  expect(query.eq).toHaveBeenCalledWith("user_id", "user-1");
  expect(query.order).toHaveBeenCalledWith("updated_at", { ascending: false });
});

it("loads relationship activity in waves of at most four owner-scoped email batches", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const refs = Array.from({ length: 850 }, (_, index) => ({ object_id: `person-${Math.floor(index / 10)}`, email_message_id: `email-${index}` }));
  const batches: string[][] = [];
  const owners: unknown[] = [];
  let active = 0, maximum = 0;
  mocks.from.mockImplementation((table: string) => {
    let ids: string[] = [];
    const query = {
      select: () => query, eq: (field: string, value: unknown) => { if (field === "user_id") owners.push(value); return query; },
      not: () => query, order: () => query, limit: () => query, in: (_field: string, values: string[]) => { ids = values; return query; },
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
        if (table === "workspace_object_source_refs") return Promise.resolve({ data: refs, error: null }).then(resolve, reject);
        if (table !== "email_messages") return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        batches.push(ids); active++; maximum = Math.max(maximum, active);
        return gate.then(() => ({ data: ids.map(id => ({ id, triage_summary: id, received_at: "2026-11-08T00:00:00Z" })), error: null }))
          .finally(() => { active--; }).then(resolve, reject);
      },
    };
    return query;
  });
  const pending = listRelationshipActivity("owner");
  try {
    for (let step = 0; step < 20; step++) await Promise.resolve();
    expect(batches).toHaveLength(4);
  } finally {
    release();
    const result = await pending;
    expect(Object.keys(result)).toHaveLength(85);
    expect(result["person-0"].map(item => item.id)).toEqual(["email-0", "email-1", "email-2"]);
  }
  expect(batches).toHaveLength(9);
  expect(batches.every(batch => batch.length <= 100)).toBe(true);
  expect(new Set(batches.flat()).size).toBe(850);
  expect(maximum).toBe(4);
  expect(owners.every(owner => owner === "owner")).toBe(true);
});

it("does not turn failed relationship activity batches into a successful empty result", async () => {
  mocks.from.mockImplementation((table: string) => {
    const query = { select: () => query, eq: () => query, not: () => query, order: () => query, limit: () => query, in: () => query,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(table === "workspace_object_source_refs"
        ? { data: [{ object_id: "person", email_message_id: "email" }], error: null }
        : table !== "email_messages" ? { data: [], error: null }
        : { data: null, error: { message: "activity unavailable" } }).then(resolve) };
    return query;
  });
  await expect(listRelationshipActivity("owner")).rejects.toThrow("activity unavailable");
});

it("counts mail a saved person took part in, not only suggestion sources", async () => {
  const filters: Record<string, Array<[string, unknown]>> = {};
  mocks.from.mockImplementation((table: string) => {
    const seen: Array<[string, unknown]> = (filters[table] ??= []);
    const query = {
      select: () => query, not: () => query, order: () => query, limit: () => query,
      eq: (field: string, value: unknown) => { seen.push([field, value]); return query; },
      in: (field: string, value: unknown) => { seen.push([field, value]); return query; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null, data: {
        workspace_object_source_refs: [],
        workspace_contacts: [
          { id: "hale", email: "ruohale@gmail.com", primary_email_normalized: "ruohale@gmail.com", entity_type: "person" },
          { id: "spse", email: "office@hollin.jp", primary_email_normalized: null, entity_type: "organization" },
        ],
        workspace_contact_identities: [{ contact_id: "hale", identity_value: "hale@hollin.jp" }],
        email_message_participants: [{ message_id: "m-new", email_normalized: "hale@hollin.jp" }, { message_id: "m-old", email_normalized: "ruohale@gmail.com" }],
        email_messages: [
          { id: "m-new", subject: "TA schedule", triage_summary: "TA schedule confirmed", received_at: "2026-11-20T00:00:00Z" },
          { id: "m-old", subject: "Hello", triage_summary: "", received_at: "2026-10-01T00:00:00Z" },
        ],
      }[table] ?? [] }).then(resolve),
    };
    return query;
  });
  const result = await listRelationshipActivity("owner");
  expect(result.hale.map(item => item.id)).toEqual(["m-new", "m-old"]);
  expect(result.spse).toBeUndefined();
  const participantEmails = filters.email_message_participants.find(([field]) => field === "email_normalized")?.[1];
  expect(participantEmails).toEqual(["ruohale@gmail.com", "hale@hollin.jp"]);
  expect(Object.values(filters).flat().filter(([field]) => field === "user_id").every(([, value]) => value === "owner")).toBe(true);
});
