import { describe, expect, it, vi } from "vitest";
import {
  classifyJobErrorMessage,
  normalizeJobQueueConcurrency,
  normalizeJobQueueLimit,
  prioritizeAndInterleaveJobsByUser,
  processClaimedJob,
  processJobQueue,
  type JobQueueAdapter,
} from "./job-queue";

type FakeJob = { id: string };

function makeAdapter(
  overrides: Partial<JobQueueAdapter<FakeJob>> = {},
): JobQueueAdapter<FakeJob> {
  return {
    name: "fake",
    claim: vi.fn(async () => [{ id: "a" }, { id: "b" }, { id: "c" }]),
    process: vi.fn(async () => {}),
    complete: vi.fn(async () => {}),
    fail: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("normalizeJobQueueLimit", () => {
  it("applies defaults and clamps to the adapter batch policy", () => {
    expect(normalizeJobQueueLimit(undefined)).toBe(5);
    expect(normalizeJobQueueLimit(Number.NaN)).toBe(5);
    expect(normalizeJobQueueLimit(0)).toBe(1);
    expect(normalizeJobQueueLimit(500)).toBe(100);
    expect(normalizeJobQueueLimit(3.9)).toBe(3);
    expect(
      normalizeJobQueueLimit(500, { min: 1, max: 20, default: 5 }),
    ).toBe(20);
    expect(
      normalizeJobQueueLimit(undefined, { min: 1, max: 20, default: 7 }),
    ).toBe(7);
  });
});

describe("normalizeJobQueueConcurrency", () => {
  it("defaults to sequential and clamps to the adapter policy", () => {
    expect(normalizeJobQueueConcurrency(undefined)).toBe(1);
    expect(normalizeJobQueueConcurrency(4)).toBe(4);
    expect(normalizeJobQueueConcurrency(99)).toBe(10);
    expect(normalizeJobQueueConcurrency(undefined, { default: 3, max: 50 })).toBe(3);
    expect(normalizeJobQueueConcurrency(99, { default: 3, max: 50 })).toBe(50);
    expect(normalizeJobQueueConcurrency(0, { default: 3, max: 50 })).toBe(1);
  });
});

describe("classifyJobErrorMessage", () => {
  it("classifies the shared LLM prefixes and defaults to retryable", () => {
    expect(classifyJobErrorMessage("LLM_BLOCKED: insufficient_balance").kind).toBe("llm-blocked");
    expect(classifyJobErrorMessage("LLM_UNCERTAIN: invalid output").kind).toBe("terminal");
    expect(classifyJobErrorMessage("connection reset").kind).toBe("retryable");
  });
});

describe("processJobQueue", () => {
  it("recovers interrupted claims before admitting new work and fails closed on recovery errors", async () => {
    const order: string[] = [];
    const adapter = makeAdapter({ recover: vi.fn(async () => { order.push("recover"); }), claim: vi.fn(async () => { order.push("claim"); return []; }) });
    await processJobQueue(adapter);
    expect(order).toEqual(["recover", "claim"]);
    vi.mocked(adapter.recover!).mockRejectedValueOnce(new Error("Recovery unavailable"));
    await expect(processJobQueue(adapter)).rejects.toThrow("Recovery unavailable");
    expect(adapter.claim).toHaveBeenCalledOnce();
  });
  it("claims with the normalized limit and completes each job in claim order", async () => {
    const adapter = makeAdapter({
      batchSize: { min: 1, max: 2, default: 5 },
      claim: vi.fn(async (limit: number) =>
        [{ id: "a" }, { id: "b" }, { id: "c" }].slice(0, limit),
      ),
    });
    const results = await processJobQueue(adapter, 10);
    expect(adapter.claim).toHaveBeenCalledWith(2);
    expect(adapter.process).toHaveBeenCalledTimes(2);
    expect(adapter.complete).toHaveBeenCalledTimes(2);
    expect(results).toEqual([
      { jobId: "a", ok: true },
      { jobId: "b", ok: true },
    ]);
  });

  it("returns an empty result set when no jobs are claimed", async () => {
    const adapter = makeAdapter({ claim: vi.fn(async () => []) });
    await expect(processJobQueue(adapter, 5)).resolves.toEqual([]);
    expect(adapter.process).not.toHaveBeenCalled();
  });

  it("merges process metadata into the ok result", async () => {
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      process: vi.fn(async () => ({ packetId: "p-1" })),
    });
    const results = await processJobQueue(adapter, 5);
    expect(results).toEqual([{ jobId: "a", ok: true, packetId: "p-1" }]);
  });

  it("runs afterComplete after complete and before recording the result", async () => {
    const order: string[] = [];
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      complete: vi.fn(async () => {
        order.push("complete");
      }),
      afterComplete: vi.fn(async () => {
        order.push("afterComplete");
      }),
    });
    await processJobQueue(adapter, 5);
    expect(order).toEqual(["complete", "afterComplete"]);
  });

  it("classifies failures, calls fail, and continues with later jobs", async () => {
    const adapter = makeAdapter({
      process: vi.fn(async (job) => {
        if (job.id === "b") throw new Error("LLM_UNCERTAIN: bogus");
      }),
    });
    const results = await processJobQueue(adapter, 5);
    expect(adapter.fail).toHaveBeenCalledTimes(1);
    expect(adapter.fail).toHaveBeenCalledWith(
      { id: "b" },
      {
        kind: "terminal",
        message: "LLM_UNCERTAIN: bogus",
        cause: expect.any(Error),
      },
    );
    expect(results).toEqual([
      { jobId: "a", ok: true },
      { jobId: "b", ok: false, error: "LLM_UNCERTAIN: bogus" },
      { jobId: "c", ok: true },
    ]);
  });

  it("prefers adapter-specific classification over module defaults", async () => {
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      process: vi.fn(async () => {
        throw new Error("EMAIL_WORK_CONTEXT_TOO_LARGE");
      }),
      classifyError: (message) =>
        /EMAIL_WORK_ATTEMPTS_EXHAUSTED|EMAIL_WORK_CONTEXT_TOO_LARGE/.test(message)
          ? { kind: "terminal", message }
          : null,
    });
    const results = await processJobQueue(adapter, 5);
    expect(adapter.fail).toHaveBeenCalledWith(
      { id: "a" },
      {
        kind: "terminal",
        message: "EMAIL_WORK_CONTEXT_TOO_LARGE",
        cause: expect.any(Error),
      },
    );
    expect(results[0].ok).toBe(false);
  });

  it("passes the raw error to classifyError and through to fail as cause", async () => {
    class DomainError extends Error {}
    const thrown = new DomainError("contract broken");
    let seenCause: unknown;
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      process: vi.fn(async () => {
        throw thrown;
      }),
      classifyError: (message, error) => {
        expect(error).toBe(thrown);
        return error instanceof DomainError
          ? { kind: "terminal", message }
          : null;
      },
      fail: vi.fn(async (_job, classified) => {
        seenCause = classified.cause;
      }),
    });
    await processJobQueue(adapter, 5);
    expect(seenCause).toBe(thrown);
  });

  it("runs lane adapters through processClaimedJob without claiming", async () => {
    const lane = makeAdapter({
      claim: undefined,
      process: vi.fn(async () => {}),
    }) as unknown as Parameters<typeof processClaimedJob>[0];
    const result = await processClaimedJob(lane, { id: "lane-1" });
    expect(result).toEqual({ jobId: "lane-1", ok: true });
    expect(lane.process).toHaveBeenCalledWith({ id: "lane-1" });
    expect(lane.complete).toHaveBeenCalled();
  });

  it("routes LLM_BLOCKED failures to fail with the llm-blocked kind", async () => {
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      process: vi.fn(async () => {
        throw new Error("LLM_BLOCKED: no_compatible_model");
      }),
    });
    await processJobQueue(adapter, 5);
    expect(adapter.fail).toHaveBeenCalledWith(
      { id: "a" },
      {
        kind: "llm-blocked",
        message: "LLM_BLOCKED: no_compatible_model",
        cause: expect.any(Error),
      },
    );
  });

  it("propagates a throwing adapter.fail and stops the drain", async () => {
    const adapter = makeAdapter({
      process: vi.fn(async () => {
        throw new Error("boom");
      }),
      fail: vi.fn(async () => {
        throw new Error("fail rpc down");
      }),
    });
    await expect(processJobQueue(adapter, 5)).rejects.toThrow("fail rpc down");
  });

  it("propagates claim errors", async () => {
    const adapter = makeAdapter({
      claim: vi.fn(async () => {
        throw new Error("claim rpc down");
      }),
    });
    await expect(processJobQueue(adapter, 5)).rejects.toThrow("claim rpc down");
  });

  it("caps in-flight jobs at the configured concurrency and keeps result order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const jobs = Array.from({ length: 8 }, (_, i) => ({ id: `j${i}` }));
    const adapter = makeAdapter({
      claim: vi.fn(async () => jobs),
      concurrency: { default: 3, max: 50 },
      process: vi.fn(async (job) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // Reverse-ish completion order to prove results stay in claim order.
        await new Promise((resolve) => setTimeout(resolve, (8 - Number(job.id.slice(1))) * 2));
        inFlight -= 1;
        if (job.id === "j5") throw new Error("transient");
      }),
    });
    const results = await processJobQueue(adapter, 10, { concurrency: 3 });
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(results.map((r) => r.jobId)).toEqual(jobs.map((j) => j.id));
    expect(results.filter((r) => !r.ok)).toEqual([
      { jobId: "j5", ok: false, error: "transient" },
    ]);
  });

  it("reports job failures to onJobError before failing", async () => {
    const calls: string[] = [];
    const adapter = makeAdapter({
      claim: vi.fn(async () => [{ id: "a" }]),
      process: vi.fn(async () => {
        throw new Error("nope");
      }),
      onJobError: () => {
        calls.push("observe");
      },
      fail: vi.fn(async () => {
        calls.push("fail");
      }),
    });
    await processJobQueue(adapter, 5);
    expect(calls).toEqual(["observe", "fail"]);
  });
});

it.each(["invalid_output", "assessment_validation_failed", "unreachable"])("does not refund an attempted %s inference", (code) => {
  expect(classifyJobErrorMessage(`LLM_BLOCKED: ${code}`).kind).toBe("retryable");
});
it.each(["capacity_wait", "account_concurrency_limit", "no_compatible_model", "authentication_failed", "insufficient_balance", "rate_limited"])("still defers pre-inference block %s", (code) => {
  expect(classifyJobErrorMessage(`LLM_BLOCKED: ${code}`).kind).toBe("llm-blocked");
});

it("keeps an oversized email as a terminal review item instead of endlessly retrying",()=>{expect(classifyJobErrorMessage("LLM_BLOCKED: capacity_request_too_large").kind).toBe("terminal");});

describe("prioritizeAndInterleaveJobsByUser", () => {
  it("puts live inbound/user jobs ahead of bulk jobs and interleaves users round-robin", () => {
    const jobs = [
      { id: "bulk-a1", user_id: "u1", reason: "recent_triage" },
      { id: "bulk-a2", user_id: "u1", reason: "manual_retriage_30d" },
      { id: "bulk-a3", user_id: "u1", reason: "proposal_backfill" },
      { id: "bulk-b1", user_id: "u2", reason: "recent_triage" },
      { id: "live-a1", user_id: "u1", reason: "inbound" },
      { id: "live-a2", user_id: "u1", reason: "inbound" },
      { id: "live-b1", user_id: "u2", reason: "inbound" },
      { id: "live-c1", user_id: "u3", reason: "user" },
    ];
    expect(prioritizeAndInterleaveJobsByUser(jobs).map((j) => j.id)).toEqual([
      "live-a1",
      "live-b1",
      "live-c1",
      "live-a2",
      "bulk-a1",
      "bulk-b1",
      "bulk-a2",
      "bulk-a3",
    ]);
  });
});
