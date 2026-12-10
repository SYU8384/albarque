// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { parseRecurringTaskDefinition } from "@/lib/recurring-tasks";
import { drainRecurringTasks, listRecurringTasks, recurringTasksEnabled } from "./recurring-tasks";

const mocks = vi.hoisted(() => ({ email: vi.fn(), search: vi.fn(), rank: vi.fn(), allowed: vi.fn(), knowledge: vi.fn(), references: vi.fn(), encrypt: vi.fn(), decrypt: vi.fn(), paused: vi.fn(async () => false) }));
vi.mock("./recurring-email-report", () => ({ recurringEmailReport: mocks.email }));
vi.mock("./recurring-finding-ranking", () => ({ rankRecurringFindings: mocks.rank }));
vi.mock("./ai-capabilities", () => ({ aiTemporarilyUnavailable: mocks.paused, canRunAiJob: mocks.allowed }));
vi.mock("./recurring-task-search", () => ({ searchRecurringTask: mocks.search }));
vi.mock("./recurring-knowledge-report", () => ({ recurringKnowledgeReport: mocks.knowledge, readRecurringReferenceFiles: mocks.references }));
vi.mock("./user-data-keys", () => ({ encryptForUser: mocks.encrypt, decryptForUser: mocks.decrypt }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each([
  [undefined, true], ["", true], ["true", true], ["false", false], ["invalid", false],
] as const)("resolves the deployment override %s to %s", (value, enabled) => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", value);
  expect(recurringTasksEnabled()).toBe(enabled);
});

it("does not search when the default-enabled queue has no user-started tasks", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", undefined);
  const rpc = vi.fn().mockResolvedValue({ data: [] });
  await expect(drainRecurringTasks(new AbortController().signal, { rpc } as never)).resolves.toEqual({ processed: 0 });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("om_claim_recurring_task_v3", { p_include_email: true, p_include_multi_source: true });
  expect(mocks.allowed).not.toHaveBeenCalled();
  expect(mocks.search).not.toHaveBeenCalled();
});

it("validates local schedules and normalizes duplicate weekdays", () => {
  const input = { title: " Grant calls ", query: " new grant calls ", timeZone: "Asia/Tokyo", localTime: "09:00", weekdays: [5, 1, 1] };
  expect(parseRecurringTaskDefinition(input)).toEqual({ ...input, title: "Grant calls", query: "new grant calls", weekdays: [1, 5] });
  expect(parseRecurringTaskDefinition({ ...input, source: "email", runImmediately: false })).toMatchObject({ source: "email", runImmediately: false });
  expect(parseRecurringTaskDefinition({ ...input, source: "web+email+knowledge" })?.source).toBe("web+email+knowledge");
  for (const invalid of [{ source: "other" }, { source: "email+web" }, { source: "web+web" }, { runImmediately: "false" }, { timeZone: "Unknown/Zone" }, { localTime: "24:10" }, { weekdays: [] }, { weekdays: [7] }]) {
    expect(parseRecurringTaskDefinition({ ...input, ...invalid })).toBeUndefined();
  }
});

it("reports the cooldown across revisions without exposing stale results", async () => {
  const task = { id: "task", revision: 2 };
  const formerRun = { id: "run", revision: 1, created_at: "2026-11-29T01:00:00Z", outcome: "matched", matches: [] };
  const runs = vi.fn().mockResolvedValue({ data: formerRun });
  const byRevision = vi.fn().mockReturnThis();
  const runQuery = {
    select: vi.fn().mockReturnThis(), eq: byRevision, order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockImplementation(count => count === 1 ? { maybeSingle: runs } : Promise.resolve({data: []})),
  };
  const taskQuery = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [task] }),
  };
  const from = vi.fn().mockImplementation(table => table === "manager_recurring_tasks" ? taskQuery : runQuery);
  const [result] = await listRecurringTasks("owner", { from } as never);
  expect(result).toEqual({ ...task, latest_run: undefined, previous_runs: [], next_manual_run_at: "2026-11-29T01:15:00.000Z" });
  expect(byRevision).toHaveBeenCalledWith("revision", 2);
  expect(byRevision.mock.calls.filter(([key]) => key === "user_id")).toEqual([["user_id", "owner"], ["user_id", "owner"]]);
});

it("keeps earlier findings accessible after an empty check of the same schedule", async () => {
  const latest = {id:"latest", created_at:"2026-11-29T08:00:00Z", outcome:"empty", matches:[]};
  const earlier = {id:"previous", created_at:"2026-11-28T08:00:00Z", outcome:"matched",
    matches:[{title:"A fellowship", url:"https://example.org/fellowship", snippet:""}]};
  const query = {select:vi.fn().mockReturnThis(), eq:vi.fn().mockReturnThis(), order:vi.fn().mockReturnThis(),
    limit:vi.fn((count: number) => count === 1 ? {maybeSingle: async () => ({data:latest})} : {data:[latest,earlier]})};
  const schedules = {select:vi.fn().mockReturnThis(), eq:vi.fn().mockReturnThis(),
    order:vi.fn().mockReturnThis(), limit:vi.fn().mockResolvedValue({data:[{id:"schedule",revision:3}]})};
  const db = {from:(table:string) => table === "manager_recurring_tasks" ? schedules : query};
  const [task] = await listRecurringTasks("owner", db as never);
  expect(task.latest_run).toEqual(latest);
  expect(task.previous_runs).toEqual([earlier]);
  expect(query.limit).toHaveBeenCalledWith(5);
  expect(query.eq).toHaveBeenCalledWith("revision",3);
});

it("performs one owner-scoped search and writes its outcome using the lease", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", undefined);
  mocks.allowed.mockResolvedValue(true);
  mocks.search.mockResolvedValue([{ title: "Raw source" }]);
  mocks.rank.mockResolvedValue([{ title: "Reviewed source" }]);
  const claim = { source: "web", user_id: "owner", run_id: "run", query: "public data grants", lease_token: "lease", created_at: "2026-11-29T01:00:00Z" };
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  await expect(drainRecurringTasks(new AbortController().signal, { rpc } as never)).resolves.toEqual({ processed: 1 });
  expect(mocks.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    userId: "owner", runId: "run", query: claim.query,
  }));
  expect(mocks.rank).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: "owner", query: claim.query }), [{ title: "Raw source" }]);
  expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_task", { p_run: "run", p_lease: "lease", p_matches: [{ title: "Reviewed source" }] });
});

it("routes mailbox runs exclusively to the owner-scoped private report publisher", async () => {
  mocks.allowed.mockResolvedValue(true);
  mocks.email.mockResolvedValue({ ciphertext: "om_enc:v1:test", hasMatches: true });
  const claim = { source: "email", user_id: "owner", run_id: "run", query: "hiring emails", lease_token: "lease",
    created_at: "2026-11-30T01:00:00Z", since_at: "2026-11-29T01:00:00Z" };
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  await drainRecurringTasks(new AbortController().signal, { rpc } as never);
  expect(mocks.email).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner", runId: "run", since: claim.since_at, until: claim.created_at }), { rpc });
  expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_email_report", { p_run: "run", p_lease: "lease", p_report: "om_enc:v1:test", p_has_matches: true });
  expect(mocks.search).not.toHaveBeenCalled();
  expect(mocks.rank).not.toHaveBeenCalled();
});

it.each(["email", "web"])("does not count a declined %s finish and continues draining", async source => {
  mocks.allowed.mockResolvedValue(true);
  mocks.email.mockResolvedValue({ ciphertext: "om_enc:v1:test", hasMatches: false });
  mocks.search.mockResolvedValue([]);
  mocks.rank.mockResolvedValue([]);
  const claim = { source, user_id: "owner", run_id: "run", query: "digest", lease_token: "stale",
    since_at: "2026-11-29T01:00:00Z", created_at: "2026-11-30T01:00:00Z" };
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: false })
    .mockResolvedValueOnce({ data: [{ ...claim, run_id: "another-run", lease_token: "current" }] })
    .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  await expect(drainRecurringTasks(new AbortController().signal, { rpc } as never)).resolves.toEqual({ processed: 1 });
  expect(rpc).toHaveBeenCalledTimes(5);
});

it("leaves due runs queued while the provider asks us to wait", async () => {
  mocks.paused.mockResolvedValueOnce(true);
  const rpc = vi.fn();
  await expect(drainRecurringTasks(new AbortController().signal, { rpc } as never)).resolves.toEqual({ processed: 0 });
  expect(rpc).not.toHaveBeenCalled();
});

it("performs no external work when disabled or AI access is unavailable", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", "false");
  const rpc = vi.fn();
  const signal = new AbortController().signal;
  await drainRecurringTasks(signal, { rpc } as never);
  expect(rpc).not.toHaveBeenCalled();
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", "true");
  mocks.allowed.mockResolvedValue(false);
  rpc.mockResolvedValueOnce({ data: [{ user_id: "owner", run_id: "run", lease_token: "lease" }] })
    .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  await drainRecurringTasks(signal, { rpc } as never);
  expect(mocks.search).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_task", { p_run: "run", p_lease: "lease", p_matches: null });
});

it.each([
  ["RECURRING_NOTE_LOOKUP_FAILED", "career_note_lookup"],
  ["private diagnostic details", "finding_ranking"],
])("logs a bounded stage and preserves the baseline when ranking fails (%s)", async (message, stage) => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", "true");
  mocks.allowed.mockResolvedValue(true);
  mocks.search.mockResolvedValue([{ title: "A public source" }]);
  mocks.rank.mockRejectedValue(new Error(message));
  const claim = { source: "web", user_id: "owner", run_id: "run", query: "private task", lease_token: "lease" };
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await drainRecurringTasks(new AbortController().signal, { rpc } as never);
    expect(warning).toHaveBeenCalledExactlyOnceWith("[recurring-tasks] run failed", { runId: "run", stage });
    expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_task", { p_run: "run", p_lease: "lease", p_matches: null });
  } finally {
    warning.mockRestore();
  }
});

it.each(["web+email+knowledge", "knowledge"] as const)("publishes %s as one owner-encrypted run", async source => {
  const claim = { source, user_id: "owner", run_id: "run", query: "Tell me what changed", lease_token: "lease",
    since_at: "2026-12-01T01:00:00Z", created_at: "2026-12-02T01:00:00Z" };
  const id = "11111111-1111-4111-8111-111111111111";
  const web = { url: "https://example.org/news", title: "News", snippet: "Updated" };
  const email = { url: "/inbox?message=" + id, title: "Email", snippet: "Private email" };
  const memory = { url: "/knowledge?view=memory&memoryEntry=" + id, title: "Memory", snippet: "Private context" };
  const mixed = source !== "knowledge";
  mocks.allowed.mockResolvedValue(true);
  mocks.search.mockResolvedValue([web]);
  mocks.rank.mockResolvedValue([web]);
  mocks.knowledge.mockResolvedValue([memory]);
  mocks.email.mockImplementation(async ({ beforePublish }) => {
    await beforePublish();
    return { ciphertext: "om_enc:v1:mail", hasMatches: true };
  });
  mocks.decrypt.mockResolvedValue(JSON.stringify({ report: "Mail overview", matches: [email] }));
  mocks.encrypt.mockResolvedValue("om_enc:v1:combined");
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  const db = { rpc } as never;
  await expect(drainRecurringTasks(new AbortController().signal, db)).resolves.toEqual({ processed: 1 });
  expect(mocks.knowledge).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner", query: claim.query }), db);
  if (mixed) {
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith({ userId: "owner", query: claim.query, runId: "run", signal: expect.any(AbortSignal) });
    expect(mocks.decrypt).toHaveBeenCalledWith("owner", "om_enc:v1:mail", db);
  } else {
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  }
  expect(mocks.encrypt).toHaveBeenCalledWith("owner", JSON.stringify({
    report: mixed ? "Mail overview" : "", matches: mixed ? [email, web, memory] : [memory],
  }), db);
  expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_private_report", {
    p_run: "run", p_lease: "lease", p_report: "om_enc:v1:combined", p_has_matches: true,
  });
});

it("uses a specific attached file on a web-only task without sending its text to search", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const reference = { id, kind: "file", title: "Brief.pdf", text: "Private source" };
  const match = { url: "/knowledge?view=files&file=" + id, title: "Brief.pdf", snippet: "Private source" };
  const claim = { source: "web", user_id: "owner", run_id: "run", query: "Find relevant grants", lease_token: "lease",
    reference_file_ids: [id], created_at: "2026-12-03T10:00:00Z" };
  mocks.allowed.mockResolvedValue(true);
  mocks.references.mockResolvedValue([reference]);
  mocks.knowledge.mockResolvedValue([match]);
  mocks.search.mockResolvedValue([]);
  mocks.rank.mockResolvedValue([]);
  mocks.encrypt.mockResolvedValue("om_enc:v1:references");
  const rpc = vi.fn().mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] });
  const db = { rpc } as never;
  await expect(drainRecurringTasks(new AbortController().signal, db)).resolves.toEqual({ processed: 1 });
  expect(mocks.references).toHaveBeenCalledWith("owner", [id], claim.query, db);
  expect(mocks.search).toHaveBeenCalledExactlyOnceWith({ userId: "owner", query: claim.query, runId: "run", signal: expect.any(AbortSignal) });
  expect(mocks.knowledge).toHaveBeenCalledWith(expect.objectContaining({ includeLibrary: false, references: [reference] }), db);
  expect(mocks.rank).toHaveBeenCalledWith(expect.objectContaining({ usePrivateContext: false, referenceFiles: [reference] }), []);
  expect(rpc).toHaveBeenNthCalledWith(2, "om_finish_recurring_private_report",
    { p_run: "run", p_lease: "lease", p_report: "om_enc:v1:references", p_has_matches: true });
});
