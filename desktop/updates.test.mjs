// @vitest-environment node
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { CHECK_INTERVAL_MS, createUpdater, FIRST_CHECK_DELAY_MS, updateUnsupportedReason } from "./updates.mjs";

function fakeAutoUpdater() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    logger: console,
    checkForUpdates: vi.fn(async () => undefined),
    quitAndInstall: vi.fn()
  });
}

const base = { isPackaged: true, platform: /** @type {NodeJS.Platform} */ ("win32"), env: {}, profile: null, hasUpdateConfig: true };

describe("updateUnsupportedReason", () => {
  it("updates only an installed copy with an update source", () => {
    expect(updateUnsupportedReason(base)).toBeNull();
    expect(updateUnsupportedReason({ ...base, isPackaged: false })).toBe("development");
    expect(updateUnsupportedReason({ ...base, profile: "demo" })).toBe("profile");
    expect(updateUnsupportedReason({ ...base, hasUpdateConfig: false })).toBe("no-update-source");
  });

  it("leaves a Linux package to the package manager, but updates an AppImage", () => {
    expect(updateUnsupportedReason({ ...base, platform: "linux" })).toBe("package-manager");
    expect(updateUnsupportedReason({ ...base, platform: "linux", env: { APPIMAGE: "/home/a/Albarque.AppImage" } })).toBeNull();
  });
});

describe("createUpdater", () => {
  it("does nothing when updating isn't supported", async () => {
    const autoUpdater = fakeAutoUpdater();
    const setTimer = vi.fn();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.1.0", unsupportedReason: "development", notify: vi.fn(), setTimer, setRepeat: vi.fn() });
    updater.start();
    await updater.check();
    expect(setTimer).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.state()).toMatchObject({ status: "unsupported", reason: "development", currentVersion: "0.1.0" });
    expect(updater.install({ restart: true })).toBe(false);
  });

  it("checks soon after start and then every few hours, downloading in the background", () => {
    const autoUpdater = fakeAutoUpdater();
    const setTimer = vi.fn(), setRepeat = vi.fn();
    createUpdater({ autoUpdater, currentVersion: "0.1.0", unsupportedReason: null, notify: vi.fn(), setTimer, setRepeat }).start();
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), FIRST_CHECK_DELAY_MS);
    expect(setRepeat).toHaveBeenCalledWith(expect.any(Function), CHECK_INTERVAL_MS);
    expect(autoUpdater.autoDownload).toBe(true);
    // Installing on quit is done by the app's own quit path.
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it("follows a download to ready, says so once, and installs on request", async () => {
    const autoUpdater = fakeAutoUpdater();
    const notify = vi.fn(), onChange = vi.fn();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.1.0", unsupportedReason: null, notify, onChange, now: () => new Date("2026-12-07T00:00:00Z") });
    autoUpdater.emit("checking-for-update");
    expect(updater.state().status).toBe("checking");
    await updater.check();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    autoUpdater.emit("update-available", { version: "0.2.0" });
    autoUpdater.emit("download-progress", { percent: 41.6 });
    expect(updater.state()).toMatchObject({ status: "downloading", availableVersion: "0.2.0", progress: 42 });
    autoUpdater.emit("update-downloaded", { version: "0.2.0" });
    autoUpdater.emit("update-downloaded", { version: "0.2.0" });
    expect(updater.state()).toMatchObject({ status: "ready", availableVersion: "0.2.0", checkedAt: "2026-12-07T00:00:00.000Z" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].title).toBe("Albarque 0.2.0 is ready");
    expect(onChange).toHaveBeenCalled();
    expect(updater.hasDownloadedUpdate()).toBe(true);
    expect(updater.install({ restart: false })).toBe(true);
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, false);
  });

  it("reports an up-to-date app and a failed check, and keeps a ready update through a later error", async () => {
    const autoUpdater = fakeAutoUpdater();
    const log = vi.fn();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.1.0", unsupportedReason: null, notify: vi.fn(), log });
    await updater.check();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit("update-not-available", { version: "0.1.0" });
    expect(updater.state().status).toBe("current");
    autoUpdater.emit("error", new Error("HttpError: 404"));
    expect(updater.state()).toMatchObject({ status: "error", reason: "check-failed" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("404"));
    autoUpdater.emit("update-downloaded", { version: "0.2.0" });
    autoUpdater.emit("error", new Error("later"));
    expect(updater.state().status).toBe("ready");
  });
});
