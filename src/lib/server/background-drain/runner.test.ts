// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { DrainConfigurationError, drainErrorCode, missingSecrets, runBackgroundDrain, selectQueues, wakeBackgroundDrainQueue, type DrainQueue } from "./runner";

const queue = (name: string, drain: DrainQueue["drain"], everyMs = 60_000): DrainQueue => ({ name, everyMs, maxRunMs: 600_000, secrets: [], flags: [], drain });

describe("selectQueues", () => {
  const schedule = [queue("a", async () => ({ processed: 0 })), queue("b", async () => ({ processed: 0 }))];
  it("enables only named queues, once each", () => {
    expect(selectQueues(schedule, " b , b ").map((q) => q.name)).toEqual(["b"]);
  });
  it("refuses to start with nothing enabled or an unknown name", () => {
    expect(() => selectQueues(schedule, undefined)).toThrow(DrainConfigurationError);
    expect(() => selectQueues(schedule, " , ")).toThrow("BACKGROUND_DRAIN_NO_QUEUES");
    expect(() => selectQueues(schedule, "a,mail")).toThrow("BACKGROUND_DRAIN_UNKNOWN_QUEUE:mail");
  });
});

describe("missingSecrets", () => {
  it("reports blank or absent names for enabled queues only", () => {
    const queues = [{ ...queue("a", async () => ({ processed: 0 })), secrets: ["ONE", "TWO", "THREE"], flags: ["FLAG"] }];
    expect(missingSecrets(queues, { ONE: "x", TWO: "  " })).toEqual(["THREE", "TWO"]);
  });
});

describe("drainErrorCode", () => {
  it("passes coded errors and hides everything else", () => {
    expect(drainErrorCode(new Error("MEMORY_LEASE_LOST"))).toBe("MEMORY_LEASE_LOST");
    expect(drainErrorCode(new Error("connect ECONNREFUSED secret-host"))).toBe("DRAIN_FAILED");
    expect(drainErrorCode("nope")).toBe("DRAIN_FAILED");
  });
});

describe("runBackgroundDrain", () => {
  it("waits the queue cadence between runs and stops on abort", async () => {
    const controller = new AbortController(), waits: number[] = [];
    const drain = vi.fn(async () => ({ processed: 1 }));
    const sleep = vi.fn(async (ms: number) => { waits.push(ms); if (waits.length === 3) controller.abort(); });
    await runBackgroundDrain({ queues: [queue("a", drain, 15_000)], heartbeat: async () => {}, signal: controller.signal, sleep });
    expect(drain).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([15_000, 15_000, 15_000]);
  });

  it("isolates a failing queue and records each outcome", async () => {
    const beats: string[] = [], lines: string[] = [];
    const outcomes = await runBackgroundDrain({
      queues: [queue("bad", async () => { throw new Error("private provider detail"); }), queue("good", async () => ({ processed: 2 }))],
      heartbeat: async (name, outcome) => { beats.push(`${name}:${outcome}`); },
      signal: new AbortController().signal,
      log: (line) => lines.push(line),
      once: true,
    });
    expect(outcomes).toEqual({ bad: "error", good: "ok" });
    expect(beats.sort()).toEqual(["bad:error", "good:ok"]);
    expect(lines.join("\n")).toContain("queue=good outcome=ok processed=2");
    expect(lines.join("\n")).toContain("queue=bad outcome=error code=DRAIN_FAILED");
    expect(lines.join("\n")).not.toContain("private provider detail");
  });

  it("keeps draining when the heartbeat cannot be written", async () => {
    const controller = new AbortController(), lines: string[] = [];
    const drain = vi.fn(async () => ({ processed: 0 }));
    let ticks = 0;
    await runBackgroundDrain({
      queues: [queue("a", drain)],
      heartbeat: async () => { throw new Error("DRAIN_HEARTBEAT_UNAVAILABLE"); },
      signal: controller.signal,
      log: (line) => lines.push(line),
      sleep: async () => { if (++ticks === 2) controller.abort(); },
    });
    expect(drain).toHaveBeenCalledTimes(2);
    expect(lines).toContain("[background-drain] queue=a heartbeat=failed");
  });

  it("reports each run's start and end so the watchdog knows what was mid-run", async () => {
    const events: string[] = [];
    await runBackgroundDrain({
      queues: [queue("a", async () => ({ processed: 0 })), queue("b", async () => { throw new Error("X"); })],
      heartbeat: async () => {}, signal: new AbortController().signal, once: true,
      onRunStart: (name) => events.push(`start:${name}`), onRunEnd: (name, outcome) => events.push(`end:${name}:${outcome}`),
    });
    expect(events.filter((event) => event.startsWith("start"))).toEqual(["start:a", "start:b"]);
    expect(events).toEqual(expect.arrayContaining(["end:a:ok", "end:b:error"]));
  });

  it("holds a queue back before its first run when the watchdog asks", async () => {
    const waits: Array<[string, number]> = [], order: string[] = [];
    await runBackgroundDrain({
      queues: [queue("held", async () => { order.push("held"); return { processed: 0 }; }), queue("free", async () => { order.push("free"); return { processed: 0 }; })],
      heartbeat: async () => {}, signal: new AbortController().signal, once: true,
      startDelays: { held: 300_000 }, log: () => {},
      sleep: async (ms) => { waits.push(["sleep", ms]); await new Promise((resolve) => setTimeout(resolve, 5)); },
    });
    expect(waits).toEqual([["sleep", 300_000]]);
    expect(order).toEqual(["free", "held"]);
  });

  it("does not let a slow queue delay another", async () => {
    const controller = new AbortController();
    let release: () => void = () => {};
    const slow = vi.fn(() => new Promise<{ processed: number }>((resolve) => { release = () => resolve({ processed: 0 }); }));
    const fast = vi.fn(async () => ({ processed: 0 }));
    let fastTicks = 0;
    const done = runBackgroundDrain({
      queues: [queue("slow", slow), queue("fast", fast)],
      heartbeat: async () => {},
      signal: controller.signal,
      sleep: async () => { if (++fastTicks === 3) { controller.abort(); release(); } },
    });
    await done;
    expect(slow).toHaveBeenCalledTimes(1);
    expect(fast).toHaveBeenCalledTimes(3);
  });

  it("wakes a sleeping queue immediately without waiting for its cadence", async () => {
    const controller = new AbortController();
    let runs = 0;
    const drain = vi.fn(async () => {
      runs += 1;
      if (runs === 2) controller.abort();
      return { processed: 0 };
    });
    const sleepStarted = new Promise<void>((resolve) => {
      void runBackgroundDrain({
        queues: [queue("a", drain, 300_000)],
        heartbeat: async () => {},
        signal: controller.signal,
        sleep: async (_ms, sleepSignal) => {
          resolve();
          await new Promise<void>((done) => {
            if (sleepSignal.aborted) return done();
            sleepSignal.addEventListener("abort", () => done(), { once: true });
          });
        },
      });
    });
    await sleepStarted;
    wakeBackgroundDrainQueue("a");
    await vi.waitFor(() => expect(drain).toHaveBeenCalledTimes(2));
  });

  it("wakes email-triage immediately when mail-sync finishes with processed mail", async () => {
    const controller = new AbortController();
    let triageRuns = 0;
    const triageDrain = vi.fn(async () => {
      triageRuns += 1;
      if (triageRuns === 2) controller.abort();
      return { processed: 0 };
    });
    const mailSyncDrain = vi.fn(async () => ({ processed: 3 }));
    let triageSleeping!: () => void;
    const triageEnteredSleep = new Promise<void>((resolve) => { triageSleeping = resolve; });

    const runPromise = runBackgroundDrain({
      queues: [
        queue("email-triage", triageDrain, 300_000),
        queue("mail-sync", async () => {
          await triageEnteredSleep;
          return mailSyncDrain();
        }, 300_000),
      ],
      heartbeat: async () => {},
      signal: controller.signal,
      sleep: async (_ms, sleepSignal) => {
        triageSleeping();
        await new Promise<void>((done) => {
          if (sleepSignal.aborted) return done();
          sleepSignal.addEventListener("abort", () => done(), { once: true });
        });
      },
    });
    await runPromise;
    expect(triageDrain).toHaveBeenCalledTimes(2);
    expect(mailSyncDrain).toHaveBeenCalledTimes(1);
  });
});
