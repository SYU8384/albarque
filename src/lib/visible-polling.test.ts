// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { startVisiblePolling } from "./visible-polling";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("visible polling", () => {
  it("backs off routine work, wakes once on interaction and restores the regular cadence", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const poll = vi.fn();
    const wake = vi.fn();
    const stop = startVisiblePolling(60_000, 120_000, poll, wake);
    try {
      vi.advanceTimersByTime(300_000);
      expect(poll).toHaveBeenCalledTimes(4);
      vi.advanceTimersByTime(60_000);
      expect(poll).toHaveBeenCalledTimes(5);
      vi.advanceTimersByTime(61_000);
      expect(poll).toHaveBeenCalledTimes(5);
      window.dispatchEvent(new Event("wheel"));
      window.dispatchEvent(new Event("pointerdown"));
      expect(wake).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      expect(poll).toHaveBeenCalledTimes(6);
    } finally { stop(); }
    vi.advanceTimersByTime(600_000);
    window.dispatchEvent(new Event("keydown"));
    expect(poll).toHaveBeenCalledTimes(6);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("polls at the idle deadline even when the recurring timer is a millisecond early", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const poll = vi.fn();
    const stop = startVisiblePolling(60_000, 120_000, poll, vi.fn());
    try {
      vi.advanceTimersByTime(359_999);
      // A delayed poll at the six-minute mark shifts the next idle deadline.
      vi.spyOn(Date, "now").mockReturnValueOnce(360_001);
      vi.advanceTimersByTime(1);
      expect(poll).toHaveBeenCalledTimes(5);

      vi.advanceTimersByTime(120_000);
      expect(poll).toHaveBeenCalledTimes(5);
      vi.advanceTimersByTime(1);
      expect(poll).toHaveBeenCalledTimes(6);

      vi.advanceTimersByTime(120_000);
      expect(poll).toHaveBeenCalledTimes(7);
    } finally { stop(); }
  });

  it("keeps a recovery poll at full cadence while visible and skips it while hidden", () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const poll = vi.fn();
    const wake = vi.fn();
    const stop = startVisiblePolling(15_000, 15_000, poll, wake);
    try {
      vi.advanceTimersByTime(360_000);
      expect(poll).toHaveBeenCalledTimes(24);
      hidden.mockReturnValue(true);
      vi.advanceTimersByTime(60_000);
      expect(poll).toHaveBeenCalledTimes(24);
      window.dispatchEvent(new Event("keydown"));
      expect(wake).not.toHaveBeenCalled();
    } finally { stop(); }
  });
});

describe("backoff polling", () => {
  it("polls at the interval while active, slows to the idle floor, then refreshes on interaction", async () => {
    const { startBackoffPolling, IDLE_POLL_MS } = await import("./visible-polling");
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const poll = vi.fn();
    const stop = startBackoffPolling(30_000, poll);
    try {
      vi.advanceTimersByTime(240_000);
      expect(poll).toHaveBeenCalledTimes(8);
      vi.advanceTimersByTime(60 * 60_000);
      // One hour idle: about one read per idle interval, not one per 30 seconds.
      expect(poll.mock.calls.length - 8).toBeLessThanOrEqual(Math.ceil(60 * 60_000 / IDLE_POLL_MS) + 1);
      const before = poll.mock.calls.length;
      window.dispatchEvent(new Event("keydown"));
      expect(poll).toHaveBeenCalledTimes(before + 1);
    } finally { stop(); }
  });

  it("never lowers an interval that is already slower than the idle floor", async () => {
    const { startBackoffPolling } = await import("./visible-polling");
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const poll = vi.fn();
    const stop = startBackoffPolling(300_000, poll);
    try {
      vi.advanceTimersByTime(900_000);
      expect(poll).toHaveBeenCalledTimes(3);
    } finally { stop(); }
  });
});
