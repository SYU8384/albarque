import { describe, expect, it, vi } from "vitest";
import { claimEmailLabelPolicyJobs } from "./email-triage-label-policy";
import { runWithConcurrency } from "./job-queue";

describe("runWithConcurrency", () => {
  it("caps in-flight invocations at the requested concurrency", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const handler = vi.fn(async (value: number) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlight -= 1;
      return value * 2;
    });

    const results = await runWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, handler);

    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(peakInFlight).toBeGreaterThan(1);
  });

  it("isolates handler failures so one bad job does not abort the batch", async () => {
    const handler = vi.fn(async (value: number) => {
      if (value === 3) throw new Error("boom");
      return value;
    });

    const results = await runWithConcurrency([1, 2, 3, 4], 2, handler);

    expect(results).toHaveLength(4);
    expect(results[2]).toBeInstanceOf(Error);
    expect((results[2] as Error).message).toBe("boom");
    expect(results.filter((result) => !(result instanceof Error))).toEqual([1, 2, 4]);
  });

  it("processes a single-item batch when concurrency exceeds batch size", async () => {
    const handler = vi.fn(async (value: string) => value.toUpperCase());
    const results = await runWithConcurrency(["a"], 5, handler);
    expect(results).toEqual(["A"]);
  });
});

describe("claimEmailLabelPolicyJobs", () => {
  it("forwards policyVersionId to the claim RPC", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    await claimEmailLabelPolicyJobs(5, { rpc } as never, { labelId: "label-1", policyVersionId: "version-1" });
    expect(rpc).toHaveBeenCalledWith("om_claim_email_label_policy_jobs", expect.objectContaining({
      p_policy_version_id: "version-1"
    }));
  });
});
