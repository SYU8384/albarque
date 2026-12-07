import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";

/**
 * The deferred-work seam (ADR-0004). Code that can run both inside a web request
 * and inside the host Background drain defers follow-up work through here, never
 * by calling Next's `after()` directly: `after()` throws outside a request scope.
 *
 * Two adapters: inside a request the default hands the task to `after()`; the
 * host process installs a step deferral that runs tasks once the current drain
 * step has finished. The desktop app runs the drain in the same process as its
 * requests, so there the step deferral is scoped to each drain run with
 * `runWithDeferredWork` and requests keep using `after()`.
 */
export type DeferredTask = () => unknown | Promise<unknown>;
type Adapter = (task: DeferredTask) => void;

let adapter: Adapter | undefined;
const scoped = new AsyncLocalStorage<Adapter>();

export function deferWork(task: DeferredTask): void {
  const current = scoped.getStore() ?? adapter;
  if (current) current(task);
  else after(task);
}

/** Runs `work` with its deferred tasks, and theirs, going to `scope` only. */
export function runWithDeferredWork<T>(scope: Adapter, work: () => T): T {
  return scoped.run(scope, work);
}

/** Installs (or, with undefined, removes) the non-request adapter. */
export function setDeferredWorkAdapter(next: Adapter | undefined): void {
  adapter = next;
}

/**
 * Adapter for a process with no request scope. Tasks start immediately and
 * `flush()` waits for every task deferred so far, including tasks those tasks
 * defer. A failing task never rejects `flush()`; its coded error is reported.
 */
export function createStepDeferral(report: (code: string) => void = () => {}) {
  const pending = new Set<Promise<void>>();
  const defer: Adapter = (task) => {
    const run = Promise.resolve()
      .then(task)
      .then(() => undefined, (error) => report(error instanceof Error && /^[A-Z][A-Z0-9_]{4,99}$/.test(error.message) ? error.message : "DEFERRED_WORK_FAILED"))
      .finally(() => pending.delete(run));
    pending.add(run);
  };
  return {
    defer,
    async flush(): Promise<void> {
      while (pending.size) await Promise.all([...pending]);
    },
  };
}
