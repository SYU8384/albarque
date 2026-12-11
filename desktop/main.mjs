// @ts-check
/**
 * Albarque's Electron main process. It starts the app server (desktop/server.mjs)
 * in a utility process on the loopback interface, behind a per-launch secret,
 * and opens the window.
 *
 *   npm run desktop                                  development server
 *   npm run desktop:build && npm run desktop:start   production build
 *   … -- --profile <name>                            a separate data folder
 *
 * Closing the window keeps Albarque running in the tray on Windows and Linux
 * (a setting), and in the Dock on macOS, so mail keeps syncing and scheduled
 * mail goes out. Quit from the tray menu (or Cmd+Q) stops it.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import electronUpdater from "electron-updater";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, screen, session, shell, Tray, utilityProcess } from "electron";
import { ICONS_DIR, trayIconPath, windowIconPath } from "./icons.mjs";
import { badgeDescription, badgePng } from "./badge.mjs";
import { parsePdfRequest, printOptions } from "./pdf.mjs";
import { keyProtection, loadMasterKey } from "./keys.mjs";
import { fitToWorkArea, minimumSize, openingBounds } from "./window-bounds.mjs";
import { createUpdater, releaseChannel, updateUnsupportedReason, verifyAppImageUpdate } from "./updates.mjs";
import { isNewerVersion, STATUS_WINDOW_SIZE, statusLocale, statusWindowHtml } from "./status-window.mjs";
import {
  chooseAppPort,
  LAUNCH_HEADER,
  linkTarget,
  newLaunchSecret,
  notificationTarget,
  openServerLog,
  otherVersionRunningMessage,
  parseProfileArg,
  parseSettingsPatch,
  readDesktopPreferences,
  resolveDataDir,
  SIGN_IN_RETURN_PATHS,
  SIGN_IN_TTL_MS,
  signInState,
  writeDesktopPreferences
} from "./shell.mjs";

const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(DESKTOP_DIR, "..");
const DEV = !app.isPackaged && process.env.NODE_ENV !== "production";
const SERVER_START_TIMEOUT_MS = 5 * 60_000;
const MAC = process.platform === "darwin";
// A test build of a branch (docs/maintenance/releases.md) runs from wherever
// it was unpacked, next to the installed app and on the same data.
const TEST_BUILD = /^[^-+]+-test\./.test(app.getVersion());
// The OS keeps "open at login" for Windows and macOS; Linux has no API for it.
// A test build leaves it alone: it would point login at the unpacked copy.
const LOGIN_ITEM_SUPPORTED = (process.platform === "win32" || MAC) && !TEST_BUILD;
// Notifications take a PNG on every platform.
const ICON = path.join(ICONS_DIR, "albarque-256.png");

app.setName("Albarque");
if (process.platform === "win32") app.setAppUserModelId("com.albarque.app");

// Decide the data folder before anything reads `userData`: a profile moves
// Chromium's own data and the single-instance lock along with the database.
const temporaryRoot = process.argv.includes("--temporary-session")
  ? mkdtempSync(path.join(app.getPath("temp"), "albarque-session-"))
  : null;
const profile = temporaryRoot ? "temporary-session" : parseProfileArg(process.argv);
const dataDir = temporaryRoot ? path.join(temporaryRoot, "workspace") : resolveDataDir(app.getPath("userData"), profile);
app.setPath("userData", temporaryRoot ?? dataDir);
if (temporaryRoot) app.setPath("sessionData", temporaryRoot);

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Electron.UtilityProcess | null} */
let serverProcess = null;
/** @type {Tray | null} */
let tray = null;
let appOrigin = "";
/** @type {import("./keys.mjs").KeyProtection | "session"} */
let keyProtectionLevel = "os";
/** @type {ReturnType<typeof createUpdater> | null} */
let updater = null;
let restartAfterUpdate = false;
/** The small "Starting Albarque…" or "Updating Albarque…" window (desktop/status-window.mjs). @type {BrowserWindow | null} */
let statusWindow = null;
/** Counts status windows asked for, so a closed one that was still being made is not shown. */
let statusGeneration = 0;
let appWindowCreated = false;

// The lock belongs to the data folder, so it also keeps a stable, a preview
// and a development build from opening the same data at once.
if (!app.requestSingleInstanceLock({ version: app.getVersion() })) {
  // Another window already has this data folder open; two writers would corrupt it.
  app.quit();
} else {
  void start().catch((error) => {
    closeStatusWindow();
    dialog.showErrorBox("Albarque could not start", error instanceof Error ? error.message : String(error));
    void quitAfterStopping(1);
  });
}

app.on("second-instance", (_event, _argv, _cwd, additionalData) => {
  showWindow();
  const message = otherVersionRunningMessage(app.getVersion(), additionalData);
  if (!message) return;
  const options = { type: /** @type {const} */ ("info"), title: "Albarque", message: "Another version of Albarque tried to open", detail: message };
  void (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
});
// macOS: clicking the Dock icon brings the hidden window back.
app.on("activate", () => showWindow());

/** @param {string} [url] an app URL to open */
function showWindow(url) {
  if (!mainWindow) return;
  if (url) void mainWindow.loadURL(url);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * Shows the small status window in place of the app: while it starts, and
 * while it quits to install an update, so neither looks frozen or gone.
 * @param {import("./status-window.mjs").StatusKind} status
 */
async function showStatusWindow(status) {
  closeStatusWindow();
  const generation = statusGeneration;
  const preferences = await readDesktopPreferences(dataDir).catch(() => null);
  if (generation !== statusGeneration) return;
  const locale = statusLocale(preferences?.locale, app.getPreferredSystemLanguages());
  let icon = "";
  try { icon = nativeImage.createFromPath(path.join(ICONS_DIR, "albarque-256.png")).resize({ width: 80, height: 80 }).toDataURL(); } catch { /* no logo then */ }
  const window = new BrowserWindow({
    ...STATUS_WINDOW_SIZE,
    useContentSize: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    center: true,
    title: "Albarque",
    icon: windowIconPath(process.platform),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1d2226" : "#faf7f2",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: "albarque-status" }
  });
  statusWindow = window;
  window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
  window.on("closed", () => { if (statusWindow === window) statusWindow = null; });
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(statusWindowHtml(status, locale, icon))}`).catch(() => undefined);
}

function closeStatusWindow() {
  statusGeneration++;
  const window = statusWindow;
  statusWindow = null;
  if (window && !window.isDestroyed()) window.destroy();
}

/** @param {{ title?: unknown, body?: unknown, url?: unknown }} message */
function showNotification(message) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title: String(message.title ?? "Albarque"), body: String(message.body ?? ""), icon: ICON });
  const target = notificationTarget(message.url, appOrigin);
  notification.on("click", () => showWindow(target ?? undefined));
  notification.show();
}

function createTray() {
  if (MAC) return;
  tray = new Tray(nativeImage.createFromPath(trayIconPath(process.platform)));
  tray.setToolTip("Albarque");
  refreshTrayMenu();
  tray.on("click", () => showWindow());
}

function refreshTrayMenu() {
  if (!tray) return;
  const ready = updater?.state().status === "ready";
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const items = [{ label: "Open Albarque", click: () => showWindow() }];
  if (ready) items.push({ label: `Restart to update (${updater?.state().availableVersion ?? ""})`, click: () => restartToUpdate() });
  items.push({ type: "separator" }, { label: "Quit Albarque", click: () => app.quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

/** Quits through the usual path (the server stops first), then installs and reopens. */
function restartToUpdate() {
  if (updater?.state().status !== "ready") return false;
  restartAfterUpdate = true;
  app.quit();
  return true;
}

async function startUpdater() {
  const preferences = await readDesktopPreferences(dataDir);
  updater = createUpdater({
    autoUpdater: /** @type {any} */ (electronUpdater.autoUpdater),
    verifyDownloaded: process.platform === "linux" ? verifyAppImageUpdate : undefined,
    currentVersion: app.getVersion(),
    unsupportedReason: updateUnsupportedReason({
      isPackaged: app.isPackaged,
      platform: process.platform,
      env: process.env,
      profile,
      hasUpdateConfig: app.isPackaged && existsSync(path.join(process.resourcesPath, "app-update.yml")),
      version: app.getVersion()
    }),
    // Until the user chooses, a copy follows the channel it came from.
    channel: preferences.updateChannel ?? releaseChannel(app.getVersion()),
    notify: (message) => showNotification({ ...message, url: "/settings/app" }),
    onChange: (state) => {
      refreshTrayMenu();
      // The page shows an "Update ready" notice with a Restart button.
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("albarque:updates:changed", state);
    }
  });
  updater.start();
}

/** Desktop settings for the page, checked against the app's own origin. */
function registerSettingsBridge() {
  /** @param {Electron.IpcMainInvokeEvent} event */
  const fromApp = (event) => {
    try {
      return Boolean(event.senderFrame) && new URL(event.senderFrame?.url ?? "").origin === appOrigin;
    } catch {
      return false;
    }
  };
  const current = async () => {
    const preferences = await readDesktopPreferences(dataDir);
    return {
      platform: process.platform,
      closeToTray: MAC ? null : preferences.closeToTray,
      keyProtection: keyProtectionLevel,
      openAtLogin: LOGIN_ITEM_SUPPORTED && !temporaryRoot ? app.getLoginItemSettings().openAtLogin : null,
      update: updater?.state() ?? null,
      version: app.getVersion(),
      dataFolder: dataDir
    };
  };
  ipcMain.handle("albarque:settings:get", async (event) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    return current();
  });
  ipcMain.handle("albarque:updates:check", async (event) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    await updater?.check();
    return current();
  });
  ipcMain.handle("albarque:updates:install", async (event) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    // restarting: false when there was no update to install any more.
    const restarting = restartToUpdate();
    return { ...(await current()), restarting };
  });
  ipcMain.handle("albarque:data-folder:open", async (event) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    // openPath answers with an error message, or "" when the folder opened.
    return (await shell.openPath(dataDir)) === "";
  });
  ipcMain.handle("albarque:badge:set", async (event, value) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    const count = Number.isInteger(value) && value > 0 ? Math.min(value, 9999) : 0;
    // macOS Dock and Linux launchers show the number. Windows has no taskbar count, so it gets a
    // small count badge (up to "9+") over the taskbar icon, and the full number in the tray tooltip.
    app.setBadgeCount(count);
    if (process.platform === "win32" && mainWindow && !mainWindow.isDestroyed())
      mainWindow.setOverlayIcon(count ? nativeImage.createFromBuffer(badgePng(count)) : null, badgeDescription(count));
    tray?.setToolTip(count ? `Albarque (${count} unread)` : "Albarque");
    return count;
  });
  // The page has already laid out what it prints; this saves it as a PDF where the user picks.
  ipcMain.handle("albarque:pdf:save", async (event, value) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    const request = parsePdfRequest(value);
    const data = await event.sender.printToPDF(printOptions(request));
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = { defaultPath: path.join(app.getPath("documents"), request.fileName), filters: [{ name: "PDF", extensions: ["pdf"] }] };
    const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return { saved: false };
    await writeFile(choice.filePath, data);
    shell.showItemInFolder(choice.filePath);
    return { saved: true };
  });
  ipcMain.handle("albarque:settings:set", async (event, value) => {
    if (!fromApp(event)) throw new Error("Not allowed.");
    const patch = parseSettingsPatch(value);
    if (patch.closeToTray !== undefined && !MAC) await writeDesktopPreferences(dataDir, { closeToTray: patch.closeToTray });
    if (patch.locale !== undefined) await writeDesktopPreferences(dataDir, { locale: patch.locale });
    if (patch.updateChannel !== undefined && updater && updater.state().status !== "unsupported") {
      await writeDesktopPreferences(dataDir, { updateChannel: patch.updateChannel });
      updater.setChannel(patch.updateChannel);
    }
    // A profile is for testing and demos; only the default data folder starts at login.
    if (patch.openAtLogin !== undefined && LOGIN_ITEM_SUPPORTED && !profile) app.setLoginItemSettings({ openAtLogin: patch.openAtLogin });
    return current();
  });
}

/**
 * Closing the window hides it rather than quitting, unless the user turned
 * that off (Windows and Linux). The first time, a notification says how to quit.
 * @param {BrowserWindow} window
 */
function keepRunningOnClose(window) {
  window.on("close", (event) => {
    if (quitting) return;
    void (async () => {
      const preferences = await readDesktopPreferences(dataDir);
      if (!MAC && !preferences.closeToTray) {
        app.quit();
        return;
      }
      if (!MAC && !preferences.closeNoticeShown) {
        await writeDesktopPreferences(dataDir, { closeNoticeShown: true });
        showNotification({
          title: "Albarque is still running",
          body: "It keeps syncing and sends scheduled mail. To quit, right-click the Albarque icon in the tray and choose Quit. You can change this in Settings, Account.",
          url: "/settings/account"
        });
      }
    })();
    event.preventDefault();
    window.hide();
  });
}

/**
 * @param {string} encryptionKey
 * @param {{ allowNewerData?: boolean }} [options]
 */
async function startServer(encryptionKey, { allowNewerData = false } = {}) {
  const port = await chooseAppPort(dataDir);
  const secret = newLaunchSecret();
  const child = utilityProcess.fork(path.join(DESKTOP_DIR, "server.mjs"), [], {
    // A packaged app lives inside app.asar, which can't be a working folder;
    // the server is told where the app is instead (ALBARQUE_APP_DIR). Its
    // working folder is the resources folder next to app.asar: on the same
    // drive, so on Windows a path made relative to it never becomes a
    // different drive's full path, which Next.js would then join onto it.
    cwd: app.isPackaged ? process.resourcesPath : APP_DIR,
    serviceName: "Albarque server",
    // Piped, not inherited: a Windows GUI app has no console to inherit, so
    // the server's errors would be lost.
    stdio: "pipe"
  });
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  // Piping to the console alone loses them in a packaged app, so they also go to logs/server.log.
  const serverLog = openServerLog(dataDir, app.getVersion());
  if (serverLog) {
    child.stdout?.pipe(serverLog, { end: false });
    child.stderr?.pipe(serverLog, { end: false });
    child.once("exit", () => serverLog.end());
  }
  serverProcess = child;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The app server did not start in time.")), SERVER_START_TIMEOUT_MS);
    child.on("message", (message) => {
      if (message?.type === "ready") {
        clearTimeout(timer);
        resolve(undefined);
      } else if (message?.type === "failed") {
        clearTimeout(timer);
        reject(Object.assign(new Error(`The app server failed to start.\n\n${message.message}`), { code: message.code ?? null }));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The app server stopped while starting (exit code ${code}).`));
    });
    child.once("spawn", () => {
      child.postMessage({ type: "start", port, secret, encryptionKey, dev: DEV, appDir: APP_DIR, dataDir, allowNewerData, temporarySession: Boolean(temporaryRoot), notificationsSupported: Notification.isSupported() });
    });
  });

  child.on("message", (message) => {
    if (message?.type === "notify") showNotification(message);
    else if (message?.type === "sign-in-return" && typeof message.path === "string") finishSignIn(message.path);
  });

  child.on("exit", (code) => {
    serverProcess = null;
    if (!quitting) {
      dialog.showErrorBox("Albarque stopped", `The app server stopped unexpectedly (exit code ${code}).`);
      app.quit();
    }
  });

  // The server listens on 127.0.0.1 only; the window calls it `localhost`, which
  // Chromium always resolves to this machine, so page, redirects and cookie share one origin.
  return { origin: `http://localhost:${port}`, secret };
}

/**
 * Starts the server. When a newer Albarque has changed the database, asks
 * first: quit (the default), or open it anyway.
 * @param {string} encryptionKey
 */
async function startServerOrAsk(encryptionKey) {
  try {
    return await startServer(encryptionKey);
  } catch (error) {
    if (/** @type {{ code?: unknown }} */ (error)?.code !== "newer-data") throw error;
    await stopFailedServer();
    const { response } = await dialog.showMessageBox({
      type: "warning",
      title: "Albarque",
      message: "This data was last opened by a newer version of Albarque",
      detail:
        `A newer build, such as a preview or development build, changed your mail database in ways Albarque ${app.getVersion()} doesn't know. ` +
        "Opening it anyway may show errors, or undo some of what the newer version saved.\n\n" +
        "The safest choice is to quit and open the newer version, or wait until this one updates. " +
        "Before changing the database, the newer version kept a copy in the database-backups folder inside your Albarque data folder.",
      buttons: ["Quit", "Open anyway"],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (response !== 1) {
      // Nothing to report: the user chose to quit.
      void quitAfterStopping(0);
      return new Promise(() => {});
    }
    return startServer(encryptionKey, { allowNewerData: true });
  }
}

/** A server that failed to start may still be running; end it before the next try. */
async function stopFailedServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child) return;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    if (!child.kill()) {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/**
 * Sign-ins open in the user's browser, keyed by their `state`, until the
 * browser comes back (or they expire).
 * @type {Map<string, number>}
 */
const pendingSignIns = new Map();

/**
 * Opens a page that the app sent the window to, such as Google's or
 * Microsoft's sign-in page, in the user's browser. Providers refuse or warn
 * about sign-in inside an app's own window, and the browser has the user's
 * password manager and existing sign-ins.
 * @param {string} url
 */
function openInBrowser(url) {
  const state = signInState(url);
  const now = Date.now();
  for (const [key, expires] of pendingSignIns) if (expires < now) pendingSignIns.delete(key);
  if (state) pendingSignIns.set(state, now + SIGN_IN_TTL_MS);
  // Reviewed: only called with URLs that linkTarget classed as external (http, https or mailto).
  // nosemgrep: albarque-electron-open-external-unchecked
  void shell.openExternal(url);
}

/**
 * The browser came back from a sign-in this app started: the window, which
 * holds the sign-in's state cookie, opens the return address to finish it.
 * @param {string} returnPath
 */
function finishSignIn(returnPath) {
  if (!appOrigin) return;
  let url;
  try {
    url = new URL(returnPath, appOrigin);
  } catch {
    return;
  }
  const state = url.searchParams.get("state") ?? "";
  const expires = pendingSignIns.get(state);
  if (url.origin !== appOrigin || !SIGN_IN_RETURN_PATHS.includes(url.pathname) || !expires || expires < Date.now()) return;
  pendingSignIns.delete(state);
  showWindow(url.toString());
}

/** @param {string} origin @param {Electron.Session} appSession */
function lockDownContents(origin, appSession) {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-navigate", (event, url) => {
      const target = linkTarget(url, origin);
      if (target === "app") return;
      event.preventDefault();
      // Reviewed: linkTarget only returns "external" for http, https and mailto URLs.
      // nosemgrep: albarque-electron-open-external-unchecked
      if (target === "external") void shell.openExternal(url);
    });
    // The app redirects to Google or Microsoft to connect mail or a calendar:
    // that page opens in the browser, and the window stays where it was.
    contents.on("will-redirect", (event, url) => {
      const target = linkTarget(url, origin);
      if (target === "app") return;
      event.preventDefault();
      if (target === "external") openInBrowser(url);
    });
    contents.setWindowOpenHandler(({ url }) => {
      const target = linkTarget(url, origin);
      if (target === "app") return { action: "allow" };
      // Reviewed: linkTarget only returns "external" for http, https and mailto URLs.
      // nosemgrep: albarque-electron-open-external-unchecked
      if (target === "external") void shell.openExternal(url);
      return { action: "deny" };
    });
  });
  appSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const fromApp = linkTarget(contents.getURL(), origin) === "app";
    // The microphone alone (voice entries in the Diary), never the camera or the screen.
    const microphone = permission === "media" && "mediaTypes" in details && Array.isArray(details.mediaTypes)
      && details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === "audio");
    callback(fromApp && (permission === "notifications" || permission === "clipboard-sanitized-write" || microphone));
  });
}

async function start() {
  await app.whenReady();
  // safeStorage works only once the app is ready.
  const smokeFixture = profile?.startsWith("smoke-") && process.env.ALBARQUE_ALLOW_WEAK_STORAGE === "1";
  if (!temporaryRoot && keyProtection(safeStorage, process.platform) !== "os" && !smokeFixture) {
    const choice = await dialog.showMessageBox({
      type: "warning", title: "Albarque", message: "Your system keychain is unavailable",
      detail: "Anyone who can read a copy of this profile may recover its mail passwords, sign-in tokens and AI keys. Unlock your keychain and reopen Albarque, or start a separate temporary session. Its database and credential key stay in memory. Downloaded files may remain in system temporary storage after an unexpected exit.",
      buttons: ["Quit", "Use a temporary session", "Continue with weak storage"], noLink: true, defaultId: 0, cancelId: 0,
    });
    if (choice.response === 1) app.relaunch({ args: [...process.argv.slice(1), "--temporary-session"] });
    if (choice.response !== 2) { app.quit(); return; }
  }
  // The server takes a few seconds to start, longer after an update.
  const previous = await readDesktopPreferences(dataDir);
  const updated = isNewerVersion(app.getVersion(), previous.lastVersion);
  void showStatusWindow(updated ? { kind: "updated", version: app.getVersion() } : { kind: "starting" }).catch(() => undefined);
  const masterKey = temporaryRoot ? null : await loadMasterKey(dataDir, safeStorage);
  keyProtectionLevel = masterKey?.protection ?? "session";
  const { origin, secret } = await startServerOrAsk(masterKey?.key ?? randomBytes(32).toString("base64"));
  appOrigin = origin;
  const appSession = temporaryRoot ? session.fromPartition("albarque-temporary", { cache: false }) : session.defaultSession;
  lockDownContents(origin, appSession);
  await startUpdater();
  registerSettingsBridge();
  createTray();
  // Browser cookies are shared across ports. Add the launch secret only to
  // requests for this app's origin, including its development WebSocket.
  appSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    for (const key of Object.keys(headers)) if (key.toLowerCase() === LAUNCH_HEADER) delete headers[key];
    const target = new URL(details.url);
    if (target.protocol === "ws:") target.protocol = "http:";
    const header = (/** @type {string} */ name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
    const site = header("sec-fetch-site");
    const source = header("origin");
    if (target.origin === origin && (!source || source === origin) && (!site || site === "same-origin" || site === "none")) {
      headers[LAUNCH_HEADER] = secret;
    }
    callback({ requestHeaders: headers });
  });

  // Open on the screen the pointer is on, at a size that suits that screen.
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const minimum = minimumSize(workArea);
  mainWindow = new BrowserWindow({
    ...openingBounds(workArea),
    minWidth: minimum.width,
    minHeight: minimum.height,
    show: false,
    title: "Albarque",
    icon: windowIconPath(process.platform),
    webPreferences: { session: appSession, contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(DESKTOP_DIR, "preload.cjs") }
  });
  appWindowCreated = true;
  keepRunningOnClose(mainWindow);
  keepOnScreen(mainWindow);
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    closeStatusWindow();
    if (previous.lastVersion !== app.getVersion()) void writeDesktopPreferences(dataDir, { lastVersion: app.getVersion() }).catch(() => undefined);
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  await mainWindow.loadURL(origin);
  if (masterKey?.status === "replaced") void explainReplacedKey(masterKey.setAside ?? "");
}

/**
 * Shrink the window when it ends up bigger than its screen: dragged to a smaller screen, or the
 * screen's resolution or scaling changed. Otherwise part of the app is cut off at the edge.
 * @param {BrowserWindow} window
 */
function keepOnScreen(window) {
  const fit = () => {
    if (window.isDestroyed() || window.isMaximized() || window.isFullScreen() || window.isMinimized()) return;
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    const minimum = minimumSize(workArea);
    window.setMinimumSize(minimum.width, minimum.height);
    const fitted = fitToWorkArea(window.getBounds(), workArea);
    if (fitted) window.setBounds(fitted);
  };
  window.on("moved", fit);
  screen.on("display-metrics-changed", fit);
  screen.on("display-removed", fit);
  window.once("closed", () => {
    screen.off("display-metrics-changed", fit);
    screen.off("display-removed", fit);
  });
}

/**
 * The saved key could not be unlocked, so a new one was made. Say what that
 * means instead of letting sign-ins and drafts fail without explanation.
 * @param {string} setAside
 */
async function explainReplacedKey(setAside) {
  const options = {
    type: /** @type {const} */ ("warning"),
    title: "Albarque",
    message: "Albarque couldn't unlock its saved passwords",
    detail:
      "This happens after the operating system is reinstalled, or when the Albarque data folder is copied from another computer. " +
      "Your mail and settings are still here. Sign in to your mail accounts again in Settings. " +
      `Drafts written before this can't be opened. The old key file was kept as ${setAside} in the data folder, in case you move it back to the computer it came from.`
  };
  if (mainWindow) await dialog.showMessageBox(mainWindow, options);
  else await dialog.showMessageBox(options);
}

// Windows are hidden, not closed, while the app runs; this only fires when one
// is destroyed, such as at quit.
// The status window alone closing, before the app's window exists, is not a quit.
app.on("window-all-closed", () => {
  if (!quitting && appWindowCreated) app.quit();
});

let quitting = false;
/** Set just before the updater takes over; its own quit must go through. */
let handingOff = false;
app.on("before-quit", (event) => {
  if (handingOff) return;
  // A second Quit while the first is still stopping the server waits for it instead of skipping it.
  event.preventDefault();
  if (!quitting) void quitAfterStopping(0);
});

/** Ask the server to close its database, then exit. @param {number} code */
async function quitAfterStopping(code) {
  quitting = true;
  // Close windows first, so no page keeps calling a server that is going away.
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  // And the tray, so a second Quit can't arrive while this one is still stopping the server.
  tray?.destroy();
  tray = null;
  // Installing takes a while and shows nothing of its own (it runs silently),
  // so say what is happening until the installer takes over.
  const installing = code === 0 && updater?.hasDownloadedUpdate() ? updater.state().availableVersion : null;
  // Showing it never holds up or stops the quit: give it a moment, then go on.
  if (installing) {
    await Promise.race([
      showStatusWindow({ kind: "installing", version: installing, restart: restartAfterUpdate }).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 1500))
    ]);
  }
  const child = serverProcess;
  if (child) {
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve(undefined);
      }, 15_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(undefined);
      });
      child.postMessage({ type: "stop" });
    });
  }
  if (temporaryRoot) {
    // Only remove the unique scratch folder created by this process. Chromium
    // can still hold a cache file open on Windows while Electron is exiting.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 1 }).catch(() => undefined);
  }
  // A downloaded update installs now; the installer replaces the app files.
  handingOff = true;
  if (code === 0 && updater?.install({ restart: restartAfterUpdate })) return;
  app.exit(code);
}
