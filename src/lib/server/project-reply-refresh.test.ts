import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ access: vi.fn(), fold: vi.fn(), overview: vi.fn(), db: vi.fn() }));
vi.mock("./ai-capabilities", () => ({ aiTemporarilyUnavailable: async () => false, canRunAiJob: m.access }));
vi.mock("./project-correspondence", () => ({ foldLinkedConversationReplies: m.fold }));
vi.mock("./project-workspace", () => ({ refreshProjectOverview: m.overview }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: m.db }));
import { drainProjectReplies, projectReplyRefreshQueued, refreshNextProjectReply } from "./project-reply-refresh";

const job = { project_id: "project", user_id: "owner", lease: "claim", revision: "arrival", arrival_at: "2026-11-22", attempts: 1 };
function fixture(jobs = [job]) {
  const mutation = { eq: vi.fn().mockReturnThis(), error: null };
  const remove = vi.fn(() => mutation);
  const update = vi.fn(() => mutation);
  const db = { rpc: vi.fn().mockResolvedValue({data: jobs}), from: (name: string) => ({
    delete: remove, update, select: () => ({ eq: () => ({ maybeSingle: () => ({ data: name === "workspace_settings" ? {locale_preference:"zh-CN"} : {locale:"ja"} }) }) }),
  }) };
  m.db.mockReturnValue(db);
  return {remove, update, mutation};
}
beforeEach(() => {vi.resetAllMocks();m.access.mockResolvedValue(true);m.fold.mockResolvedValue("saved");});
it("refreshes closed projects from an owned claim, using automatic inference and the workspace language", async () => {
  const {remove,mutation} = fixture();
  expect(await refreshNextProjectReply()).toBe(1);
  expect(m.access).toHaveBeenCalledWith("owner",job.arrival_at,expect.anything());
  expect(m.fold).toHaveBeenCalledWith("owner","project","zh-CN",true);
  expect(remove).toHaveBeenCalledOnce();
  expect(mutation.eq).toHaveBeenCalledWith("revision","arrival");
});
it("performs no inference for an empty queue or an ineligible owner", async () => {
  fixture([]);expect(await refreshNextProjectReply()).toBe(0);
  fixture();m.access.mockResolvedValue(false);await refreshNextProjectReply();
  expect(m.fold).not.toHaveBeenCalled();
});
it("retains a concurrent revision for retry and releases only the claimed lease", async () => {
  const {remove,update,mutation} = fixture();m.fold.mockResolvedValue("stale");
  await expect(refreshNextProjectReply()).rejects.toThrow("Concurrent");
  expect(remove).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledWith({available_at:expect.any(String)});
  expect(update).toHaveBeenCalledWith({lease:null,lease_until:null});
  expect(mutation.eq).toHaveBeenCalledWith("lease","claim");
});

function queue(claims: Array<typeof job | null | "down">) {
  const mutation = { eq: vi.fn().mockReturnThis(), error: null };
  const rpc = vi.fn(async () => {
    const next = claims.shift();
    return next === "down" ? { data: null, error: { message: "down" } } : { data: next ? [next] : [], error: null };
  });
  m.db.mockReturnValue({ rpc, from: () => ({
    delete: () => mutation, update: () => mutation,
    select: () => ({ eq: () => ({ maybeSingle: () => ({ data: { locale_preference: "en" } }) }) }),
  }) });
  return rpc;
}
it("drains several projects in one pass and stops when the queue is empty", async () => {
  queue([{ ...job, project_id: "a" }, { ...job, project_id: "b" }, null, null, null]);
  await expect(drainProjectReplies()).resolves.toEqual({ processed: 2 });
  expect(m.fold.mock.calls.map(call => call[1]).sort()).toEqual(["a", "b"]);
});
it("continues past a failed project, which is already rescheduled, and bounds one pass", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  queue([{ ...job, project_id: "fails" }, ...Array.from({ length: 20 }, (_, index) => ({ ...job, project_id: "p" + index }))]);
  m.fold.mockImplementation(async (_owner: string, project: string) => project === "fails" ? "stale" : "saved");
  await expect(drainProjectReplies()).resolves.toEqual({ processed: 12 });
  expect(m.fold).toHaveBeenCalledTimes(12);
});
it("fails the pass only when the queue itself is unreachable and stops on abort", async () => {
  queue(["down", "down", "down"]);
  await expect(drainProjectReplies()).rejects.toThrow("Project reply queue unavailable");
  const controller = new AbortController(); controller.abort();
  const rpc = queue([job]);
  await expect(drainProjectReplies(controller.signal)).resolves.toEqual({ processed: 0 });
  expect(rpc).not.toHaveBeenCalled();
});
it("reports whether a durable refresh is queued for the owner's project", async () => {
  const filters: unknown[][] = [];
  const query = { eq: (...args: unknown[]) => { filters.push(args); return query; }, lt: (...args: unknown[]) => { filters.push(args); return query; },
    maybeSingle: vi.fn().mockResolvedValueOnce({ data: { project_id: "project" }, error: null }).mockResolvedValueOnce({ data: null, error: { message: "x" } }) };
  const db = { from: vi.fn(() => ({ select: () => query })) };
  expect(await projectReplyRefreshQueued("owner", "project", db as never)).toBe(true);
  expect(await projectReplyRefreshQueued("owner", "project", db as never)).toBe(false);
  expect(db.from).toHaveBeenCalledWith("project_reply_refresh_jobs");
  expect(filters).toContainEqual(["user_id", "owner"]);
  expect(filters).toContainEqual(["attempts", 6]);
});
