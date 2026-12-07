// @vitest-environment node
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { superviseDrain } from "./process";

// Real worker threads: the point is that a blocked worker cannot block the watchdog.
const workerFile = resolve("src/lib/server/background-drain/process.fixture-worker.cjs");
const fast = { tickStaleMs: 150, checkEveryMs: 20, baseBackoffMs: 60_000, maxBackoffMs: 60_000, stopGraceMs: 500 };
const until = async (condition: () => boolean, ms = 4_000) => { const end = Date.now() + ms; while (!condition() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };

it("kills a worker whose event loop is blocked, records the suspect and keeps the other queue running", async () => {
  const controller = new AbortController(), lines: string[] = [], beats: string[] = [];
  const done = superviseDrain({
    workerFile, signal: controller.signal, log: (line) => lines.push(line), ...fast,
    queues: [{ name: "spin", maxRunMs: 60_000 }, { name: "good", maxRunMs: 60_000 }],
    heartbeat: async (queue, outcome) => { beats.push(`${queue}:${outcome}`); },
  });
  await until(() => lines.some((line) => line.includes("watchdog=DRAIN_EVENT_LOOP_BLOCKED")));
  const kill = lines.find((line) => line.includes("watchdog="))!;
  // The spinning queue is always a suspect; the other is too only if it happened to be mid-run.
  expect(kill).toMatch(/suspects=(good,)?spin /);
  expect(kill).toContain("action=restart-worker");
  expect(beats).toEqual(expect.arrayContaining(["spin:error"]));
  const killsSoFar = lines.filter((line) => line.includes("watchdog=")).length;
  // Held back for a minute, the spinning queue cannot freeze the replacement worker.
  await new Promise((r) => setTimeout(r, 500));
  expect(lines.filter((line) => line.includes("watchdog=")).length).toBe(killsSoFar);
  controller.abort();
  await done;
}, 15_000);

it("kills a worker for a run that outlives its limit even though the loop is responsive", async () => {
  const controller = new AbortController(), lines: string[] = [], beats: string[] = [];
  const done = superviseDrain({
    workerFile, signal: controller.signal, log: (line) => lines.push(line), ...fast,
    queues: [{ name: "stall", maxRunMs: 120 }, { name: "good", maxRunMs: 60_000 }],
    heartbeat: async (queue, outcome) => { beats.push(`${queue}:${outcome}`); },
  });
  await until(() => lines.some((line) => line.includes("watchdog=DRAIN_RUN_TIMEOUT")));
  expect(lines.find((line) => line.includes("watchdog="))).toContain("suspects=stall");
  expect(beats).toEqual(["stall:error"]);
  controller.abort();
  await done;
}, 15_000);

it("stops cleanly on abort without any watchdog action", async () => {
  const controller = new AbortController(), lines: string[] = [];
  const done = superviseDrain({ workerFile, signal: controller.signal, log: (line) => lines.push(line), ...fast, queues: [{ name: "good", maxRunMs: 60_000 }], heartbeat: async () => {} });
  await new Promise((r) => setTimeout(r, 200));
  controller.abort();
  const outcomes = await done;
  expect(outcomes).toEqual({ good: "ok" });
  expect(lines.filter((line) => line.includes("watchdog=") || line.includes("stop-timeout"))).toEqual([]);
}, 15_000);
