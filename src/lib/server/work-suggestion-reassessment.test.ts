import { expect, it, vi } from "vitest";
import { suggestionTestDb } from "./work-suggestion-test-db";
const mocks = vi.hoisted(() => ({ db: vi.fn(), enqueue: vi.fn(), process: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: mocks.db }));
vi.mock("./email-work-store", () => ({ processEmailWorkExtractionJobs: mocks.process }));
vi.mock("./email-work-job-queue", () => ({ enqueueEmailWorkJob: mocks.enqueue }));
import { getSuggestionAnalysisIssue, queueSuggestionReassessments } from "./work-suggestion-reassessment";
it("drains existing trigger-enqueued jobs even when the current scan adds none", async () => {
  mocks.db.mockReturnValue(suggestionTestDb());
  mocks.process.mockResolvedValue([{ jobId: "queued-before", ok: true }]);
  expect(await queueSuggestionReassessments("u")).toEqual({ enqueued: 0, processed: 1 });
  expect(mocks.process).toHaveBeenCalledWith(1, expect.anything(), { kind: "suggestion_reassessment", userId: "u" });
});

it("reports a safe credential issue from the user's latest attempted reassessment", async () => {
  const q: any = { select: vi.fn(()=>q), eq: vi.fn(()=>q), like:vi.fn(()=>q), gt:vi.fn(()=>q), order:vi.fn(()=>q), limit:vi.fn(()=>q), maybeSingle:vi.fn(async()=>({data:{last_error:'No API key found for provider, private path'},error:null})) };
  mocks.db.mockReturnValue({from:()=>q});
  expect(await getSuggestionAnalysisIssue("u")).toBe("runtime_credentials");
  expect(q.eq).toHaveBeenCalledWith("user_id","u");
  expect(q.eq).toHaveBeenCalledWith("kind","suggestion_reassessment");
});
