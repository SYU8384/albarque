import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { DesktopAppSettings } from "./DesktopAppSettings";

const win = window as Window & { albarqueDesktop?: unknown };
afterEach(() => { delete win.albarqueDesktop; });

it("points to the desktop app from a browser", async () => {
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText("These settings are in the Albarque desktop app.")).toBeInTheDocument();
});

it("shows and changes the tray and login settings on Windows", async () => {
  const setSettings = vi.fn(async (patch: object) => ({ platform: "win32", closeToTray: true, openAtLogin: false, ...patch }));
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false })), setSettings };
  renderWithIntl(<DesktopAppSettings />);
  const tray = await screen.findByRole("checkbox", { name: /Keep Albarque running when the window is closed/ });
  const login = screen.getByRole("checkbox", { name: /Open Albarque when you sign in/ });
  expect(tray).toBeChecked();
  expect(login).not.toBeChecked();
  fireEvent.click(login);
  await waitFor(() => expect(setSettings).toHaveBeenCalledWith({ openAtLogin: true }));
  await waitFor(() => expect(login).toBeChecked());
  fireEvent.click(tray);
  await waitFor(() => expect(setSettings).toHaveBeenCalledWith({ closeToTray: false }));
});

it("leaves out settings the platform does not have", async () => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "linux", closeToTray: true, openAtLogin: null })), setSettings: vi.fn() };
  renderWithIntl(<DesktopAppSettings />);
  await screen.findByRole("checkbox", { name: /Keep Albarque running/ });
  expect(screen.queryByRole("checkbox", { name: /Open Albarque when you sign in/ })).not.toBeInTheDocument();
});

it("says so when a change fails", async () => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false })), setSettings: vi.fn(async () => { throw new Error("x"); }) };
  renderWithIntl(<DesktopAppSettings />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /Keep Albarque running/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
});

it.each([
  ["weak", /no keyring/],
  ["none", /stored without encryption/],
] as const)("warns when saved passwords are %s-protected", async (keyProtection, text) => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "linux", closeToTray: true, openAtLogin: null, keyProtection })), setSettings: vi.fn() };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText(text)).toBeInTheDocument();
});

it("says nothing about protection when the keychain holds the key", async () => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, keyProtection: "os" })), setSettings: vi.fn() };
  renderWithIntl(<DesktopAppSettings />);
  await screen.findByRole("checkbox", { name: /Keep Albarque running/ });
  expect(screen.queryByRole("note")).not.toBeInTheDocument();
});

const update = (patch: object) => ({ status: "idle", currentVersion: "0.1.0", availableVersion: null, progress: null, checkedAt: null, reason: null, ...patch });

it("shows the version and checks for updates on request", async () => {
  const checkForUpdates = vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, version: "0.1.0", update: update({ status: "current" }) }));
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, version: "0.1.0", update: update({}) })), setSettings: vi.fn(), checkForUpdates };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText("Version 0.1.0")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  await waitFor(() => expect(checkForUpdates).toHaveBeenCalled());
  expect(await screen.findByText("Albarque is up to date.")).toBeInTheDocument();
});

it("offers to restart when an update is ready", async () => {
  const installUpdate = vi.fn(async () => ({}));
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, update: update({ status: "ready", availableVersion: "0.2.0" }) })), setSettings: vi.fn(), installUpdate };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText(/Albarque 0.2.0 is ready/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  await waitFor(() => expect(installUpdate).toHaveBeenCalled());
});

it("explains why a copy doesn't update itself, without a check button", async () => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "linux", closeToTray: true, openAtLogin: null, update: update({ status: "unsupported", reason: "package-manager" }) })), setSettings: vi.fn() };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText("Update Albarque with your system's package manager.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check for updates" })).not.toBeInTheDocument();
});

it("shows the data folder and opens it", async () => {
  const openDataFolder = vi.fn(async () => true);
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, dataFolder: "C:\\Users\\a\\AppData\\Roaming\\Albarque" })), setSettings: vi.fn(), openDataFolder };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText(/AppData/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
  await waitFor(() => expect(openDataFolder).toHaveBeenCalled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("lets the user choose an update channel, and labels a preview copy", async () => {
  type Channel = "stable" | "preview" | "dev";
  const setSettings = vi.fn(async (patch: { updateChannel?: Channel }) => ({ platform: "win32", closeToTray: true, openAtLogin: false, version: "0.2.0-beta.1", update: update({ channel: "preview", updateChannel: patch.updateChannel }) }));
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: false, version: "0.2.0-beta.1", update: update({ channel: "preview", updateChannel: "preview" }) })), setSettings };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText("Version 0.2.0-beta.1 · Preview")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Update channel" })).toBeInTheDocument();
  const preview = screen.getByRole("radio", { name: /^Preview/ });
  const dev = screen.getByRole("radio", { name: /^Dev/ });
  expect(preview).toBeChecked();
  expect(screen.getByRole("radio", { name: /^Stable/ })).not.toBeChecked();
  // Dev says who it is for.
  expect(dev).toHaveAccessibleName(expect.stringContaining("For helping develop Albarque"));
  fireEvent.click(dev);
  await waitFor(() => expect(setSettings).toHaveBeenCalledWith({ updateChannel: "dev" }));
  await waitFor(() => expect(dev).toBeChecked());
});

it("explains that a test build doesn't update, with no channel choice", async () => {
  win.albarqueDesktop = { getSettings: vi.fn(async () => ({ platform: "win32", closeToTray: true, openAtLogin: null, version: "0.2.1-test.4", update: update({ status: "unsupported", reason: "test-build", channel: "dev", updateChannel: "dev" }) })), setSettings: vi.fn() };
  renderWithIntl(<DesktopAppSettings />);
  expect(await screen.findByText("Version 0.2.1-test.4 · Dev")).toBeInTheDocument();
  expect(screen.getByText(/This is a test build/)).toBeInTheDocument();
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
});
