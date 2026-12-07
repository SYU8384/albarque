/**
 * Watchdog policy for the Background drain (ADR-0004). Queues run in a worker
 * thread; this state machine runs in the main thread, which a CPU-bound hang in
 * the worker cannot block. It decides when the worker must be killed and which
 * queues to hold back afterwards. Pure: no timers, threads or I/O.
 */
export type WatchdogReason = "DRAIN_EVENT_LOOP_BLOCKED" | "DRAIN_RUN_TIMEOUT";
export type WatchdogAction = { reason: WatchdogReason; suspects: string[] };

export type SupervisedQueue = { name: string; maxRunMs: number };
export type SupervisorOptions = {
  queues: readonly SupervisedQueue[];
  /** The worker posts a tick every few seconds; silence this long means its event loop is blocked. */
  tickStaleMs?: number;
  /** First hold-back after a kill; doubles per consecutive kill, up to maxBackoffMs. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
};

export class DrainSupervisor {
  private readonly maxRunMs: Map<string, number>;
  private readonly tickStaleMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly running = new Map<string, number>();
  private readonly strikes = new Map<string, number>();
  private readonly heldUntil = new Map<string, number>();
  private lastTick: number;

  constructor(options: SupervisorOptions, now: number) {
    this.maxRunMs = new Map(options.queues.map((queue) => [queue.name, queue.maxRunMs]));
    this.tickStaleMs = options.tickStaleMs ?? 90_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 5 * 60_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60 * 60_000;
    this.lastTick = now;
  }

  /** A fresh worker has started: nothing is running and its clock starts now. */
  workerStarted(now: number): void {
    this.running.clear();
    this.lastTick = now;
  }

  tick(now: number): void {
    this.lastTick = now;
  }

  runStarted(queue: string, now: number): void {
    this.running.set(queue, now);
  }

  /** A completed run proves the queue is not stuck; an ordinary failure is not a strike. */
  runEnded(queue: string, outcome: "ok" | "error"): void {
    this.running.delete(queue);
    if (outcome === "ok") {
      this.strikes.delete(queue);
      this.heldUntil.delete(queue);
    }
  }

  /**
   * Returns what to kill the worker for, or undefined. A blocked event loop
   * implicates every queue that was mid-run, since any of them could own the
   * CPU; an overlong run implicates only itself.
   */
  check(now: number): WatchdogAction | undefined {
    if (now - this.lastTick > this.tickStaleMs) return { reason: "DRAIN_EVENT_LOOP_BLOCKED", suspects: [...this.running.keys()].sort() };
    const overdue = [...this.running].filter(([queue, startedAt]) => now - startedAt > (this.maxRunMs.get(queue) ?? Infinity)).map(([queue]) => queue).sort();
    return overdue.length ? { reason: "DRAIN_RUN_TIMEOUT", suspects: overdue } : undefined;
  }

  /** Records a kill: each suspect is held back, longer every consecutive time. */
  workerKilled(action: WatchdogAction, now: number): void {
    for (const queue of action.suspects) {
      const strikes = (this.strikes.get(queue) ?? 0) + 1;
      this.strikes.set(queue, strikes);
      this.heldUntil.set(queue, now + Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (strikes - 1)));
    }
    this.running.clear();
  }

  /** How long each queue must wait before its first run in the next worker. */
  startDelays(now: number): Record<string, number> {
    const delays: Record<string, number> = {};
    for (const [queue, until] of this.heldUntil) if (until > now) delays[queue] = until - now;
    return delays;
  }
}
