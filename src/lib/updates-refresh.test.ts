import { expect, it, vi } from "vitest";
import { createUpdatesRead, subscribeUpdatesRefresh } from "./updates-refresh";

it("shares an in-flight read for the same owner and allows the next refresh", async () => {
  const read = createUpdatesRead<number>();
  const load = vi.fn(async () => 1);
  const owner = read("owner", "state", load);
  expect(read("owner", "state", load)).toBe(owner);
  const other = read("other", "state", load);
  expect(other).not.toBe(owner);
  await Promise.all([owner, other]);
  await read("owner", "state", load);
  expect(load).toHaveBeenCalledTimes(3);
});

it("shares one visible timer per cadence and removes it after the last subscriber", () => {
  const timer = vi.spyOn(window, "setInterval");
  const clear = vi.spyOn(window, "clearInterval");
  const stopFirst = subscribeUpdatesRefresh(60_000, vi.fn());
  const stopSecond = subscribeUpdatesRefresh(60_000, vi.fn());
  try {
    expect(timer).toHaveBeenCalledOnce();
    stopFirst();
    expect(clear).not.toHaveBeenCalled();
    stopSecond();
    expect(clear).toHaveBeenCalledOnce();
  } finally {
    stopFirst();
    stopSecond();
    timer.mockRestore();
    clear.mockRestore();
  }
});
