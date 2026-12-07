import { Worker } from "node:worker_threads";
import type { DrainHeartbeat, DrainLog, DrainOutcome } from "./runner";
import { DrainSupervisor, type SupervisedQueue } from "./supervisor";

/**
 * Process wiring for the watchdog (ADR-0004). The main thread supervises one
 * worker thread that runs every queue. A CPU-bound hang in a queue blocks only
 * the worker; the main thread notices the silence, terminates the worker,
 * records the failure and starts a fresh worker with the suspect held back.
 */
export type WorkerMessage =
  | { type: "tick" }
  | { type: "start"; queue: string }
  | { type: "end"; queue: string; outcome: DrainOutcome }
  | { type: "done"; outcomes: Record<string, DrainOutcome> };
export type WorkerInput = { queues: string[]; startDelays: Record<string, number>; once: boolean };

type SuperviseOptions = {
  workerFile: string;
  queues: readonly SupervisedQueue[];
  heartbeat: DrainHeartbeat;
  signal: AbortSignal;
  log?: DrainLog;
  once?: boolean;
  tickStaleMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** How often the watchdog looks at the worker. */
  checkEveryMs?: number;
  /** How long a stopping worker gets to finish its runs before it is terminated. */
  stopGraceMs?: number;
};

/** Resolves when the signal aborts and the worker has stopped, or, in `once` mode, when every queue has run once. */
export async function superviseDrain(options: SuperviseOptions): Promise<Record<string, DrainOutcome>> {
  const { workerFile, queues, heartbeat, signal, log = () => {}, once = false, checkEveryMs = 5_000, stopGraceMs = 100_000 } = options;
  const supervisor = new DrainSupervisor(options, Date.now());
  const outcomes: Record<string, DrainOutcome> = {};

  while (!signal.aborted) {
    const worker = new Worker(workerFile, { workerData: { queues: queues.map((queue) => queue.name), startDelays: supervisor.startDelays(Date.now()), once } satisfies WorkerInput });
    supervisor.workerStarted(Date.now());
    let finished = false;
    const exited = new Promise<number>((resolve) => worker.once("exit", resolve));
    worker.on("error", () => log("[background-drain] worker=error"));
    worker.on("message", (message: WorkerMessage) => {
      if (message.type === "tick") supervisor.tick(Date.now());
      else if (message.type === "start") supervisor.runStarted(message.queue, Date.now());
      else if (message.type === "end") { supervisor.runEnded(message.queue, message.outcome); outcomes[message.queue] = message.outcome; }
      else if (message.type === "done") finished = true;
    });

    const stop = () => worker.postMessage("stop");
    signal.addEventListener("abort", stop, { once: true });
    let killed = false;
    const watchdog = setInterval(() => {
      const action = supervisor.check(Date.now());
      if (!action || killed) return;
      killed = true;
      log(`[background-drain] watchdog=${action.reason} suspects=${action.suspects.join(",") || "none"} action=restart-worker`);
      supervisor.workerKilled(action, Date.now());
      for (const queue of action.suspects) {
        outcomes[queue] = "error";
        void heartbeat(queue, "error").catch(() => log(`[background-drain] queue=${queue} heartbeat=failed`));
      }
      void worker.terminate();
    }, checkEveryMs);

    let graceTimer: NodeJS.Timeout | undefined;
    if (signal.aborted) stop();
    const onAbortGrace = () => { graceTimer = setTimeout(() => { log("[background-drain] worker=stop-timeout action=terminate"); void worker.terminate(); }, stopGraceMs); };
    signal.addEventListener("abort", onAbortGrace, { once: true });

    await exited;
    clearInterval(watchdog);
    clearTimeout(graceTimer);
    signal.removeEventListener("abort", stop);
    signal.removeEventListener("abort", onAbortGrace);

    if (finished || signal.aborted) break;
    if (once) break; // a kill or crash in once mode is reported through outcomes, never retried
    if (!killed) {
      // The worker died on its own. Give the cause a moment to clear before starting another.
      log("[background-drain] worker=exited-unexpectedly action=restart-worker");
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, 5_000); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });
    }
  }
  return outcomes;
}
