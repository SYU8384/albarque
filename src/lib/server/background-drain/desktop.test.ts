// @vitest-environment node
import { expect, it, vi } from "vitest";
const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));
import { deferWork } from "../deferred-work";
import { startDesktopBackground } from "./desktop";
import type { DrainQueue } from "./runner";

const queue = (name: string, drain: DrainQueue["drain"]): DrainQueue => ({ name, everyMs: 60_000, maxRunMs: 60_000, secrets: [], flags: [], drain });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

it("runs every queue at start to catch up, then waits for its cadence", async () => {
  const runs: string[] = [];
  const sleeps: number[] = [];
  const heartbeat = vi.fn(async () => {});
  const background = startDesktopBackground({
    queues: [queue("email-send-queue", async () => { runs.push("send"); return { processed: 1 }; }), queue("mail-sync", async () => { runs.push("sync"); return { processed: 0 }; })],
    heartbeat,
    sleep: (ms, signal) => { sleeps.push(ms); return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })); },
  });
  await vi.waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(2));
  expect(runs.sort()).toEqual(["send", "sync"]);
  expect(heartbeat).toHaveBeenCalledWith("email-send-queue", "ok");
  await vi.waitFor(() => expect(sleeps).toEqual([60_000, 60_000]));
  expect(await background.stop()).toEqual({ "email-send-queue": "ok", "mail-sync": "ok" });
});

it("finishes a run's deferred work before the run counts as done, without using after()", async () => {
  const order: string[] = [];
  const heartbeat = vi.fn(async () => { order.push("heartbeat"); });
  const background = startDesktopBackground({
    queues: [queue("agent-memory", async () => {
      deferWork(async () => { await tick(); order.push("deferred"); });
      return { processed: 1 };
    })],
    heartbeat,
    sleep: (_ms, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
  });
  await vi.waitFor(() => expect(heartbeat).toHaveBeenCalled());
  await background.stop();
  expect(order).toEqual(["deferred", "heartbeat"]);
  expect(after).not.toHaveBeenCalled();
});

it("keeps going when one queue fails, and logs only a code", async () => {
  const lines: string[] = [];
  const heartbeat = vi.fn(async () => {});
  const background = startDesktopBackground({
    queues: [queue("mail-sync", async () => { throw new Error("token for someone@example.com expired"); }), queue("email-triage", async () => ({ processed: 0 }))],
    heartbeat,
    log: (line) => lines.push(line),
    sleep: (_ms, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
  });
  await vi.waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(2));
  expect(heartbeat).toHaveBeenCalledWith("mail-sync", "error");
  expect(heartbeat).toHaveBeenCalledWith("email-triage", "ok");
  expect(lines.join("\n")).not.toContain("someone@example.com");
  await background.stop();
});

it("stops within the grace period even if a run hangs", async () => {
  const background = startDesktopBackground({
    queues: [queue("manager-routines", () => new Promise(() => {}))],
    heartbeat: async () => {},
  });
  await tick();
  const started = Date.now();
  expect(await background.stop(20)).toEqual({});
  expect(Date.now() - started).toBeLessThan(1_000);
});

it("runs only the queues named in ALBARQUE_BACKGROUND_QUEUES, or all of them", async () => {
  const { onlyQueues } = await import("./desktop");
  const queues = [{ name: "mail-sync" }, { name: "connected-updates" }, { name: "email-send-queue" }];
  expect(onlyQueues(queues, undefined)).toEqual(queues);
  expect(onlyQueues(queues, " ")).toEqual(queues);
  expect(onlyQueues(queues, "connected-updates, mail-sync")).toEqual([{ name: "mail-sync" }, { name: "connected-updates" }]);
});
