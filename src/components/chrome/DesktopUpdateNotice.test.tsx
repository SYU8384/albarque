import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import { DesktopUpdateNotice } from "./DesktopUpdateNotice";

type Listener = (state: unknown) => void;
const state = (status: string, availableVersion: string | null = null) => ({ status, currentVersion: "0.1.7", availableVersion, progress: null, checkedAt: null, reason: null, channel: "stable", updateChannel: "stable" });

function installBridge(initial = state("idle")) {
  let listener: Listener = () => {};
  const bridge = {
    getSettings: vi.fn().mockResolvedValue({ platform: "win32", closeToTray: true, openAtLogin: false, update: initial }),
    setSettings: vi.fn().mockResolvedValue({}),
    installUpdate: vi.fn().mockResolvedValue({ update: initial }),
    onUpdateChange: vi.fn((next: Listener) => { listener = next; return () => { listener = () => {}; }; })
  };
  (window as unknown as { albarqueDesktop?: unknown }).albarqueDesktop = bridge;
  return { bridge, emit: (value: unknown) => act(() => listener(value)) };
}

describe("DesktopUpdateNotice", () => {
  afterEach(() => {
    delete (window as unknown as { albarqueDesktop?: unknown }).albarqueDesktop;
    window.localStorage.clear();
  });

  it("shows nothing in a browser", () => {
    const { container } = render(<DesktopUpdateNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it("appears once an update has downloaded, and restarts to install it", async () => {
    const { bridge, emit } = installBridge();
    render(<DesktopUpdateNotice />);
    await waitFor(() => expect(bridge.getSettings).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
    await emit(state("ready", "0.1.8"));
    expect(screen.getByRole("status")).toHaveTextContent("Albarque 0.1.8 is ready to install.");
    bridge.installUpdate.mockResolvedValue({ update: state("ready", "0.1.8") });
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Restarting…" })).toBeDisabled();
  });

  it("lets the user try again when the update stopped being ready", async () => {
    const { bridge } = installBridge(state("ready", "0.1.8"));
    // Declined, though another update became ready by the time it answered.
    bridge.installUpdate.mockResolvedValue({ update: state("ready", "0.1.9"), restarting: false });
    render(<DesktopUpdateNotice />);
    fireEvent.click(await screen.findByRole("button", { name: "Restart now" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Restart now" })).toBeEnabled());
  });

  it("tells the desktop app the page's language", async () => {
    const { bridge } = installBridge();
    render(<DesktopUpdateNotice />, { locale: "ja" });
    await waitFor(() => expect(bridge.setSettings).toHaveBeenCalledWith({ locale: "ja" }));
  });

  it("stays hidden for that version after Later, and comes back for a newer one", async () => {
    const { emit } = installBridge(state("ready", "0.1.8"));
    render(<DesktopUpdateNotice />);
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
    await emit(state("ready", "0.1.8"));
    expect(screen.queryByRole("status")).toBeNull();
    await emit(state("ready", "0.1.9"));
    expect(screen.getByRole("status")).toHaveTextContent("0.1.9");
  });
});
