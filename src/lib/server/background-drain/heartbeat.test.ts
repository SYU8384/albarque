// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createDrainHeartbeat, drainQueueState, readBackgroundDrainHealth, recordDrainStart } from "./heartbeat";

const at = (iso: string) => () => new Date(iso);

describe("drain heartbeat writes", () => {
  it("upserts one row per queue and outcome", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    const db = { from: vi.fn(() => ({ upsert })) };
    await createDrainHeartbeat(db as never, at("2026-11-19T10:00:00.000Z"))("agent-memory", "ok");
    expect(db.from).toHaveBeenCalledWith("runtime_job_state");
    expect(upsert).toHaveBeenCalledWith({ job_key: "background_drain:agent-memory:ok", last_ran_at: "2026-11-19T10:00:00.000Z", updated_at: "2026-11-19T10:00:00.000Z" });
  });

  it("reports an unavailable store with a coded error", async () => {
    const db = { from: () => ({ upsert: async () => ({ error: { message: "private" } }) }) };
    await expect(createDrainHeartbeat(db as never)("agent-memory", "error")).rejects.toThrow("DRAIN_HEARTBEAT_UNAVAILABLE");
  });

  it("replaces the previous process marker on start", async () => {
    const like = vi.fn(async () => ({ error: null })), upsert = vi.fn(async () => ({ error: null }));
    const db = { from: () => ({ delete: () => ({ like }), upsert }) };
    const sha = "a".repeat(40);
    await recordDrainStart(db as never, sha, at("2026-11-19T10:00:00.000Z"));
    expect(like).toHaveBeenCalledWith("job_key", "background_drain:commit:%");
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ job_key: `background_drain:commit:${sha}` }));
    await expect(recordDrainStart(db as never, "not a sha; drop")).rejects.toThrow("DRAIN_COMMIT_INVALID");
  });
});

describe("drainQueueState", () => {
  const now = Date.parse("2026-11-19T10:10:00Z");
  it("is never before any run", () => expect(drainQueueState(60_000, null, null, now)).toBe("never"));
  it("is healthy after a recent success", () => expect(drainQueueState(60_000, "2026-11-19T10:09:30Z", "2026-11-19T10:00:00Z", now)).toBe("healthy"));
  it("is failing when the latest run failed", () => expect(drainQueueState(60_000, "2026-11-19T10:08:00Z", "2026-11-19T10:09:30Z", now)).toBe("failing"));
  it("is stale after three missed cadences plus slack", () => {
    expect(drainQueueState(60_000, "2026-11-19T10:06:01Z", null, now)).toBe("healthy");
    expect(drainQueueState(60_000, "2026-11-19T10:05:59Z", null, now)).toBe("stale");
  });
});

describe("readBackgroundDrainHealth", () => {
  const db = (data: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ like: async () => ({ data, error }) }) }) });
  it("reports every scheduled queue and the running commit", async () => {
    const health = await readBackgroundDrainHealth(db([
      { job_key: "background_drain:agent-memory:ok", last_ran_at: "2026-11-19T10:09:30+00:00" },
      { job_key: "background_drain:commit:abc1234", last_ran_at: "2026-11-19T09:00:00+00:00" },
      { job_key: "background_drain:retired-queue:ok", last_ran_at: "2026-11-01T00:00:00+00:00" },
    ]) as never, at("2026-11-19T10:10:00Z"));
    expect(health.commit).toBe("abc1234");
    expect(health.startedAt).toBe("2026-11-19T09:00:00+00:00");
    expect(health.queues).toContainEqual({ name: "agent-memory", everyMs: 60_000, lastOkAt: "2026-11-19T10:09:30+00:00", lastErrorAt: null, state: "healthy" });
    // A scheduled queue with no heartbeat is reported, a heartbeat for an unscheduled queue is not.
    expect(health.queues).toContainEqual({ name: "mail-sync", everyMs: 120_000, lastOkAt: null, lastErrorAt: null, state: "never" });
    expect(health.queues.map((queue) => queue.name)).not.toContain("retired-queue");
  });
  it("shows a queue that has never run when the host process is absent", async () => {
    const health = await readBackgroundDrainHealth(db([]) as never);
    expect(health).toMatchObject({ commit: null, startedAt: null });
    expect(health.queues.length).toBeGreaterThan(0);
    expect(health.queues.every((queue) => queue.state === "never")).toBe(true);
  });
  it("fails closed with a coded error", async () => {
    await expect(readBackgroundDrainHealth(db(null, { message: "private" }) as never)).rejects.toThrow("DRAIN_HEALTH_UNAVAILABLE");
  });
});
