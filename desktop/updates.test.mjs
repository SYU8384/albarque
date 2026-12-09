// @vitest-environment node
import { generateKeyPairSync, createHash, sign } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { CHECK_INTERVAL_MS, createUpdater, FIRST_CHECK_DELAY_MS, releaseChannel, updateUnsupportedReason, verifyAppImageUpdate } from "./updates.mjs";

function fakeAutoUpdater() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    autoDownload: false,
    allowPrerelease: true,
    allowDowngrade: true,
    /** @type {string | null} */
    _channel: null,
    get channel() { return this._channel; },
    // Like electron-updater, setting the channel turns downgrades on.
    set channel(value) { this._channel = value; this.allowDowngrade = true; },
    autoInstallOnAppQuit: true,
    logger: console,
    checkForUpdates: vi.fn(async () => undefined),
    quitAndInstall: vi.fn()
  });
}

const base = { isPackaged: true, platform: /** @type {NodeJS.Platform} */ ("win32"), env: {}, profile: null, hasUpdateConfig: true };

describe("releaseChannel", () => {
  it("reads the channel from the version's pre-release part", () => {
    expect(releaseChannel("0.2.0")).toBe("stable");
    expect(releaseChannel("0.2.0+build.5")).toBe("stable");
    expect(releaseChannel("0.2.0-beta.1")).toBe("preview");
    expect(releaseChannel("0.2.0-rc.2")).toBe("preview");
    expect(releaseChannel("0.2.0-dev.42")).toBe("dev");
    expect(releaseChannel("0.2.0-dev.42+sha.1a2b3c4")).toBe("dev");
    expect(releaseChannel("0.2.0-test.7")).toBe("dev");
  });
});

describe("updateUnsupportedReason", () => {
  it("never updates a portable test build, but updates development and preview builds", () => {
    expect(updateUnsupportedReason({ ...base, version: "0.2.0-test.7" })).toBe("test-build");
    expect(updateUnsupportedReason({ ...base, version: "0.2.0-dev.42" })).toBeNull();
    expect(updateUnsupportedReason({ ...base, version: "0.2.0-beta.1" })).toBeNull();
  });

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

  it("follows only the chosen channel, and never downgrades", () => {
    const autoUpdater = fakeAutoUpdater();
    // electron-updater would pick a channel by itself from a beta version.
    const updater = createUpdater({ autoUpdater, currentVersion: "0.2.0-beta.1", unsupportedReason: null, notify: vi.fn() });
    expect(autoUpdater).toMatchObject({ channel: "latest", allowPrerelease: false, allowDowngrade: false });
    expect(updater.state()).toMatchObject({ channel: "preview", updateChannel: "stable" });
  });

  it("switches channel and looks for an update on it straight away", () => {
    const autoUpdater = fakeAutoUpdater();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.2.0", unsupportedReason: null, notify: vi.fn() });
    updater.setChannel("dev");
    expect(autoUpdater).toMatchObject({ channel: "dev", allowPrerelease: true, allowDowngrade: false });
    expect(updater.state().updateChannel).toBe("dev");
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit("update-not-available", {});
    updater.setChannel("preview");
    expect(autoUpdater).toMatchObject({ channel: "beta", allowPrerelease: true, allowDowngrade: false });
    autoUpdater.emit("update-not-available", {});
    updater.setChannel("stable");
    expect(autoUpdater).toMatchObject({ channel: "latest", allowPrerelease: false, allowDowngrade: false });
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(3);
    // Choosing the same channel again changes nothing.
    autoUpdater.emit("update-not-available", {});
    updater.setChannel("stable");
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(3);
  });

  it("starts on the channel it is given", () => {
    const autoUpdater = fakeAutoUpdater();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.2.1-dev.42", unsupportedReason: null, channel: "dev", notify: vi.fn() });
    expect(autoUpdater).toMatchObject({ channel: "dev", allowPrerelease: true, allowDowngrade: false });
    expect(updater.state()).toMatchObject({ channel: "dev", updateChannel: "dev" });
  });

  it("remembers the chosen channel when updating isn't supported", () => {
    const autoUpdater = fakeAutoUpdater();
    const updater = createUpdater({ autoUpdater, currentVersion: "0.2.0", unsupportedReason: "package-manager", notify: vi.fn() });
    updater.setChannel("preview");
    expect(updater.state().updateChannel).toBe("preview");
    expect(autoUpdater.channel).toBeNull();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });
});

it("binds Linux update approval to the downloaded bytes and version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "albarque-signature-"));
  try {
    const {privateKey,publicKey} = generateKeyPairSync("ed25519");
    const keyFile = pathToFileURL(join(dir,"public.pem"));
    const downloadedFile = join(dir,"release.AppImage");
    await writeFile(keyFile, publicKey.export({type:"spki",format:"pem"}));
    await writeFile(downloadedFile,"release bytes");
    const digest = createHash("sha512").update("release bytes").digest("base64");
    const version = "0.2.0";
    const signature = sign(null,Buffer.from(["albarque-appimage-v1",version,digest,""].join("\n")),privateKey).toString("base64");
    const info = {version,downloadedFile,albarqueSignature:signature};
    await expect(verifyAppImageUpdate(info,keyFile)).resolves.toBeUndefined();
    await expect(verifyAppImageUpdate({...info,version:"0.2.1"},keyFile)).rejects.toThrow();
    await writeFile(downloadedFile,"different bytes");
    await expect(verifyAppImageUpdate(info,keyFile)).rejects.toThrow();
    const autoUpdater = fakeAutoUpdater();
    const updater = createUpdater({autoUpdater,currentVersion:"0.1.0",unsupportedReason:null,notify:vi.fn(),verifyDownloaded: item => verifyAppImageUpdate(item,keyFile)});
    autoUpdater.emit("update-downloaded",info);
    expect(updater.install({restart:true})).toBe(false);
    await vi.waitFor(() => expect(updater.state().status).toBe("error"));
    expect(updater.hasDownloadedUpdate()).toBe(false);
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("discards a pending AppImage verification when the channel changes", async () => {
  const autoUpdater = fakeAutoUpdater();
  let finish = () => {};
  const verification = new Promise(resolve => { finish = () => resolve(undefined); });
  const updater = createUpdater({
    autoUpdater, currentVersion: "0.1.0", unsupportedReason: null,
    notify: vi.fn(), verifyDownloaded: () => verification,
  });
  autoUpdater.emit("update-downloaded", { version: "0.2.0" });
  updater.setChannel("dev");
  finish();
  await verification;
  expect(updater.install({ restart: true })).toBe(false);
  expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
});
