import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import { WebUpdateBanner } from "./WebUpdateBanner";

describe("WebUpdateBanner", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible"
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stays hidden when /version.json matches currentBuildId", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ buildId: "build-1", latestTag: "web-1" }), { status: 200 })
    ) as unknown as typeof fetch;

    render(<WebUpdateBanner currentBuildId="build-1" cooldownMs={60_000} />);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows refresh prompt when /version.json reports a newer buildId and triggers onRefresh", async () => {
    const onRefresh = vi.fn();
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ buildId: "build-2", latestTag: "web-2" }), { status: 200 })
    ) as unknown as typeof fetch;

    render(<WebUpdateBanner currentBuildId="build-1" cooldownMs={60_000} onRefresh={onRefresh} />);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("A new version of Albarque is available.");
    });

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("dismisses for the current buildId and re-appears when an even newer buildId arrives", async () => {
    let serverBuild = "build-2";
    global.fetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ buildId: serverBuild }), { status: 200 })
    ) as unknown as typeof fetch;

    render(<WebUpdateBanner currentBuildId="build-1" cooldownMs={60_000} />);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(screen.getByRole("status")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();

    // Within cooldown: does not fetch again.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);

    // After cooldown with build-3: fetches and re-appears.
    serverBuild = "build-3";
    vi.advanceTimersByTime(61_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(screen.getByRole("status")).toBeInTheDocument();
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
