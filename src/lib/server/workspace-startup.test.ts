// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { getWorkspaceForUser, getWorkspaceContentForUser } from "./workspace-store";
const m = vi.hoisted(() => ({ from: vi.fn(), calls: [] as Array<{ table: string; operation: string; columns: string; filters: unknown[][] }> }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: m.from }) }));
vi.mock("./single-agents-note", () => ({ ensureSingleAgentsNote: async () => ({ agentsNoteId: "agents", migrated: false }) }));
const note = { id: "agents", title: "AGENTS.md", folder_path: "OpenClaw", note_type: "skill", body_md: "Instructions", frontmatter_json: {}, trust_state: "trusted", tags: [], updated_at: "2026-11-08T00:00:00Z" };
beforeEach(() => {
  m.calls.length = 0;
  m.from.mockImplementation((table: string) => {
    const call = { table, operation: "read", columns: "*", filters: [] as unknown[][] }; m.calls.push(call);
    let single = false;
    const query = {
      select: (columns: string) => { call.columns = columns; return query; },
      delete: () => { call.operation = "delete"; return query; },
      eq: (...args: unknown[]) => { call.filters.push(args); return query; },
      in: () => query, gt: () => query, order: () => query, limit: () => query,
      maybeSingle: () => { single = true; return query; },
      then: (resolve: (value: unknown) => unknown) => {
        const rows = table === "workspace_settings" ? [{ user_id: "owner", onboarding_complete: true, agents_note_id: "agents", chat_messages: [{ id: "old", role: "assistant", body: "x".repeat(20000), createdAt: "2026-11-08" }] }]
          : table === "notes" ? [note, { ...note, id: "history", title: "Research", body_md: "x".repeat(100000) }]
          : table === "source_refs" ? [{ id: "source", source_type: "email", excerpt: "x".repeat(100000) }] : [];
        const filtered = call.operation === "delete" ? [] : rows.filter(row => call.filters.every(([key, value]) => key !== "id" || ("id" in row && row.id === value)));
        const data = call.columns === "*" ? filtered : filtered.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => call.columns.split(",").includes(key))));
        return Promise.resolve({ data: single ? data[0] ?? null : data, error: null }).then(resolve);
      },
    };
    return query;
  });
});
it("loads core startup state without historical content, full chat JSON or cleanup writes", async () => {
  const workspace = await getWorkspaceForUser("owner", undefined, { projection: "startup" });
  expect(workspace.onboardingComplete).toBe(true);
  expect(workspace.notes.map(note => note.id)).toEqual(["agents"]);
  expect(workspace.chatMessages).toEqual([]);
  expect(m.calls.some(call => call.operation === "delete")).toBe(false);
  expect(m.calls.some(call => ["source_refs", "note_source_refs", "agent_session_items", "memory_candidates", "memory_facts", "note_folders"].includes(call.table))).toBe(false);
  expect(m.calls.every(call => call.filters.some(([key, value]) => key === "user_id" && value === "owner"))).toBe(true);
  expect(JSON.stringify(workspace).length).toBeLessThan(10000);
});

it("loads deferred content without re-reading core domain tables", async () => {
  const content = await getWorkspaceContentForUser("owner");
  expect(content.notes.map(note => note.id)).toEqual(["agents", "history"]);
  expect(content.chatMessages).toHaveLength(1);
  expect(m.calls.filter(call => call.operation === "read").every(call => !["workspace_contacts", "workspace_tasks", "workspace_plans", "workspace_calendar_items", "connectors"].includes(call.table))).toBe(true);
  expect(m.calls.every(call => call.filters.some(([key, value]) => key === "user_id" && value === "owner"))).toBe(true);
});
it("keeps the startup payload independent of large historical notes and legacy chat", async () => {
  const full = await getWorkspaceForUser("owner");
  const fullReads = m.calls.filter(call => call.operation === "read").length;
  const fullWrites = m.calls.filter(call => call.operation !== "read").length;
  m.calls.length = 0;
  const startup = await getWorkspaceForUser("owner", undefined, { projection: "startup" });
  const fullBytes = Buffer.byteLength(JSON.stringify(full)), startupBytes = Buffer.byteLength(JSON.stringify(startup));
  expect(startupBytes).toBeLessThan(fullBytes / 20);
  if (process.env.OM_PERF_MEASURE === "1") console.info(JSON.stringify({ fullBytes, startupBytes, fullReads, fullWrites, startupReads: m.calls.filter(call => call.operation === "read").length, startupWrites: m.calls.filter(call => call.operation !== "read").length }));
});
