// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));
import { createStepDeferral, deferWork, runWithDeferredWork, setDeferredWorkAdapter } from "./deferred-work";

afterEach(() => { setDeferredWorkAdapter(undefined); after.mockReset(); });

it("hands work to after() inside a request by default", () => {
  const task = vi.fn();
  deferWork(task);
  expect(after).toHaveBeenCalledWith(task);
  expect(task).not.toHaveBeenCalled();
});

it("uses the installed adapter and never touches after() outside a request", async () => {
  const deferral = createStepDeferral();
  setDeferredWorkAdapter(deferral.defer);
  const task = vi.fn(async () => {});
  deferWork(task);
  await deferral.flush();
  expect(task).toHaveBeenCalledTimes(1);
  expect(after).not.toHaveBeenCalled();
});

it("flush waits for work deferred by deferred work", async () => {
  const deferral = createStepDeferral(), order: string[] = [];
  setDeferredWorkAdapter(deferral.defer);
  deferWork(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push("first");
    deferWork(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); order.push("second"); });
  });
  await deferral.flush();
  expect(order).toEqual(["first", "second"]);
});

it("reports a coded failure without rejecting the step or leaking private text", async () => {
  const codes: string[] = [], deferral = createStepDeferral((code) => codes.push(code));
  deferral.defer(() => { throw new Error("MEMORY_LEASE_LOST"); });
  deferral.defer(async () => { throw new Error("imap password rejected for someone@example.com"); });
  await expect(deferral.flush()).resolves.toBeUndefined();
  expect(codes.sort()).toEqual(["DEFERRED_WORK_FAILED", "MEMORY_LEASE_LOST"]);
});

it("flush resolves immediately when nothing is pending", async () => {
  await expect(createStepDeferral().flush()).resolves.toBeUndefined();
});

it("scopes a run's deferred work, and its follow-ups, to that run while requests keep using after()", async () => {
  const deferral = createStepDeferral(), order: string[] = [];
  await runWithDeferredWork(deferral.defer, async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    deferWork(async () => {
      order.push("run");
      deferWork(() => { order.push("follow-up"); });
    });
  });
  const request = vi.fn();
  deferWork(request);
  await deferral.flush();
  expect(order).toEqual(["run", "follow-up"]);
  expect(after).toHaveBeenCalledTimes(1);
  expect(after).toHaveBeenCalledWith(request);
});
