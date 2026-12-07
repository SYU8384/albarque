// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DrainSupervisor } from "./supervisor";

const queues = [{ name: "mail-sync", maxRunMs: 20 * 60_000 }, { name: "agent-memory", maxRunMs: 10 * 60_000 }];
const make = (now = 0) => new DrainSupervisor({ queues, tickStaleMs: 90_000, baseBackoffMs: 5 * 60_000, maxBackoffMs: 60 * 60_000 }, now);

describe("DrainSupervisor", () => {
  it("leaves a responsive worker alone", () => {
    const s = make();
    s.runStarted("mail-sync", 1_000);
    s.tick(60_000);
    expect(s.check(149_000)).toBeUndefined();
  });

  it("flags a blocked event loop and implicates every queue that was mid-run", () => {
    const s = make();
    s.runStarted("mail-sync", 1_000);
    s.runStarted("agent-memory", 2_000);
    s.runEnded("agent-memory", "ok");
    s.tick(5_000);
    expect(s.check(95_000)).toBeUndefined();
    expect(s.check(95_001)).toEqual({ reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: ["mail-sync"] });
  });

  it("restarts a blocked worker even when no queue was mid-run", () => {
    const s = make();
    expect(s.check(90_001)).toEqual({ reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: [] });
  });

  it("flags a run that outlives its own limit while the loop still ticks", () => {
    const s = make();
    s.runStarted("agent-memory", 0);
    s.runStarted("mail-sync", 0);
    for (let t = 30_000; t <= 10 * 60_000 + 30_000; t += 30_000) s.tick(t);
    expect(s.check(10 * 60_000)).toBeUndefined();
    expect(s.check(10 * 60_000 + 1)).toEqual({ reason: "DRAIN_RUN_TIMEOUT", suspects: ["agent-memory"] });
  });

  it("holds a suspect back longer after each consecutive kill, up to the cap", () => {
    const s = make();
    const kill = (now: number) => { s.workerKilled({ reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: ["mail-sync"] }, now); return s.startDelays(now); };
    expect(kill(0)).toEqual({ "mail-sync": 5 * 60_000 });
    expect(kill(1_000)).toEqual({ "mail-sync": 10 * 60_000 });
    expect(kill(2_000)).toEqual({ "mail-sync": 20 * 60_000 });
    for (let i = 0; i < 6; i++) kill(3_000);
    expect(s.startDelays(3_000)).toEqual({ "mail-sync": 60 * 60_000 });
  });

  it("does not hold back queues that were not implicated, and the hold shrinks with time", () => {
    const s = make();
    s.workerKilled({ reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: ["mail-sync"] }, 0);
    expect(s.startDelays(60_000)).toEqual({ "mail-sync": 4 * 60_000 });
    expect(s.startDelays(5 * 60_000)).toEqual({});
  });

  it("clears strikes after a successful run but not after an ordinary failure", () => {
    const s = make();
    const action = { reason: "DRAIN_EVENT_LOOP_BLOCKED" as const, suspects: ["mail-sync"] };
    s.workerKilled(action, 0);
    s.runStarted("mail-sync", 300_000); s.runEnded("mail-sync", "error");
    s.workerKilled(action, 400_000);
    expect(s.startDelays(400_000)).toEqual({ "mail-sync": 10 * 60_000 });
    s.runStarted("mail-sync", 1_000_000); s.runEnded("mail-sync", "ok");
    expect(s.startDelays(1_000_000)).toEqual({});
    s.workerKilled(action, 1_100_000);
    expect(s.startDelays(1_100_000)).toEqual({ "mail-sync": 5 * 60_000 });
  });

  it("forgets what was running when a new worker starts", () => {
    const s = make();
    s.runStarted("mail-sync", 0);
    s.workerStarted(500_000);
    expect(s.check(500_000 + 21 * 60_000 - 21 * 60_000 + 1_000)).toBeUndefined();
    expect(s.check(500_000 + 90_001)).toEqual({ reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: [] });
  });
});
