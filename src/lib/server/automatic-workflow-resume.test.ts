import { describe, expect, it, vi } from "vitest";
import { resumePausedWorkflows } from "./automatic-workflow-resume";

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));

function fakeDb(rows: Array<{ workflow: string; paused_at: string }>, outcomes: Record<string, boolean>) {
  const filters: unknown[][] = [];
  const rpc = vi.fn(async (_name: string, args: { p_workflow: string }) => ({ data: outcomes[args.p_workflow], error: null }));
  const query = {
    select: () => query,
    eq: (...args: unknown[]) => { filters.push(["eq", ...args]); return query; },
    not: (...args: unknown[]) => { filters.push(["not", ...args]); return Promise.resolve({ data: rows, error: null }); },
  };
  return { db: { from: () => query, rpc } as never, rpc, filters };
}

describe("resumePausedWorkflows", () => {
  it("resumes each of the owner's paused workflows and counts busy ones", async () => {
    const { db, rpc, filters } = fakeDb(
      [{ workflow: "chat:email_summary", paused_at: "2026-12-06T00:00:00Z" }, { workflow: "triage_email_event:email_triage", paused_at: "2026-12-06T01:00:00Z" }],
      { "chat:email_summary": true, "triage_email_event:email_triage": false },
    );
    await expect(resumePausedWorkflows("user-1", db)).resolves.toEqual({ resumed: 1, busy: 1 });
    expect(filters).toContainEqual(["eq", "user_id", "user-1"]);
    expect(rpc).toHaveBeenCalledWith("om_resume_automatic_workflow", { p_user: "user-1", p_workflow: "chat:email_summary", p_paused_at: "2026-12-06T00:00:00Z", p_actor: "user-1" });
  });

  it("does nothing when nothing is paused", async () => {
    const { db, rpc } = fakeDb([], {});
    await expect(resumePausedWorkflows("user-1", db)).resolves.toEqual({ resumed: 0, busy: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });
});
