// @ts-check
/**
 * The desktop shell's pure parts: where data lives, which port the app uses,
 * and which requests may reach the in-process server. Kept free of Electron
 * imports so they can be tested in Node.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";

export const LAUNCH_COOKIE = "albarque_launch";
export const LOOPBACK_HOST = "127.0.0.1";

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * The hidden `--profile <name>` (or `--profile=<name>`) launch option, for
 * testing, demo data and power users (plan decision 7). Returns null when absent.
 * @param {readonly string[]} argv
 */
export function parseProfileArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let value;
    if (arg === "--profile") value = argv[i + 1];
    else if (arg.startsWith("--profile=")) value = arg.slice("--profile=".length);
    else continue;
    if (value === undefined || !PROFILE_NAME.test(value)) {
      throw new Error("--profile needs a name of lowercase letters, digits, - or _ (at most 40 characters).");
    }
    return value;
  }
  return null;
}

/**
 * The one place the data folder is decided. Without a profile it is Electron's
 * per-user `userData` folder; a profile gets its own folder beneath it, so its
 * database, browser storage and single-instance lock are all separate.
 * @param {string} userData
 * @param {string | null} profile
 */
export function resolveDataDir(userData, profile) {
  return profile ? path.join(userData, "profiles", profile) : userData;
}

/** @param {number} port */
function portIsFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, LOOPBACK_HOST, () => server.close(() => resolve(true)));
  });
}

function anyFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, LOOPBACK_HOST, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * The app's port, kept across launches. Browser storage belongs to an origin,
 * and the origin includes the port, so a new port would forget it. A new port
 * is chosen only when the saved one is taken.
 * @param {string} dataDir
 * @returns {Promise<number>}
 */
export async function chooseAppPort(dataDir) {
  const file = path.join(dataDir, "desktop.json");
  /** @type {{ port?: unknown }} */
  let saved = {};
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch {
    // First launch, or an unreadable file: choose a new port.
  }
  const savedPort = saved.port;
  if (typeof savedPort === "number" && Number.isInteger(savedPort) && savedPort > 1024 && savedPort < 65536 && (await portIsFree(savedPort))) {
    return savedPort;
  }
  const port = await anyFreePort();
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify({ ...saved, port }, null, 2) + "\n");
  return port;
}

/** A fresh secret for this launch only. */
export function newLaunchSecret() {
  return randomBytes(32).toString("base64url");
}

/**
 * @param {string | undefined} header
 * @param {string} name
 */
export function readCookie(header, name) {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * Whether a request may reach the app. Local mode treats every request as the
 * user, so the server answers only the app's own window: the request must name
 * a loopback host (no DNS rebinding) and carry this launch's secret cookie,
 * which only the window's session holds. The window uses `localhost`;
 * `127.0.0.1` is the address the server listens on.
 * @param {{ host?: string, cookie?: string }} headers
 * @param {{ port: number, secret: string }} launch
 */
export function isAllowedRequest(headers, launch) {
  if (headers.host !== `${LOOPBACK_HOST}:${launch.port}` && headers.host !== `localhost:${launch.port}`) return false;
  const presented = readCookie(headers.cookie, LAUNCH_COOKIE);
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(launch.secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Where a link should open: inside the app window, in the user's browser or
 * mail app, or nowhere.
 * @param {string} url
 * @param {string} appOrigin
 * @returns {"app" | "external" | "block"}
 */
export function linkTarget(url, appOrigin) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "block";
  }
  if (parsed.origin === appOrigin) return "app";
  if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") return "external";
  return "block";
}

/**
 * Desktop preferences kept in `desktop.json` next to the port.
 * - closeToTray: closing the window leaves Albarque running in the tray, so
 *   mail keeps syncing and scheduled mail goes out (Windows and Linux; on
 *   macOS the app stays in the Dock, as Mac apps do).
 * - closeNoticeShown: the first close has explained how to quit.
 * - previewUpdates: also take preview (pre-release) versions. null until the
 *   user chooses, so a preview copy can default to staying on previews.
 * "Open at login" is not stored here: the operating system owns it.
 * @typedef {{ closeToTray: boolean, closeNoticeShown: boolean, previewUpdates: boolean | null }} DesktopPreferences
 */

/** @param {string} dataDir */
async function readDesktopFile(dataDir) {
  try {
    const value = JSON.parse(await readFile(path.join(dataDir, "desktop.json"), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} dataDir
 * @returns {Promise<DesktopPreferences>}
 */
export async function readDesktopPreferences(dataDir) {
  const saved = await readDesktopFile(dataDir);
  return {
    closeToTray: typeof saved.closeToTray === "boolean" ? saved.closeToTray : true,
    closeNoticeShown: saved.closeNoticeShown === true,
    previewUpdates: typeof saved.previewUpdates === "boolean" ? saved.previewUpdates : null
  };
}

/**
 * Saves preferences, keeping everything else in the file (such as the port).
 * @param {string} dataDir
 * @param {Partial<DesktopPreferences>} patch
 */
export async function writeDesktopPreferences(dataDir, patch) {
  const saved = await readDesktopFile(dataDir);
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, "desktop.json"), JSON.stringify({ ...saved, ...patch }, null, 2) + "\n");
}

/**
 * The settings a page may change, from untrusted renderer input. Unknown keys
 * and non-boolean values are dropped.
 * @param {unknown} value
 * @returns {{ closeToTray?: boolean, openAtLogin?: boolean, previewUpdates?: boolean }}
 */
export function parseSettingsPatch(value) {
  /** @type {{ closeToTray?: boolean, openAtLogin?: boolean, previewUpdates?: boolean }} */
  const patch = {};
  if (!value || typeof value !== "object") return patch;
  const input = /** @type {Record<string, unknown>} */ (value);
  if (typeof input.closeToTray === "boolean") patch.closeToTray = input.closeToTray;
  if (typeof input.openAtLogin === "boolean") patch.openAtLogin = input.openAtLogin;
  if (typeof input.previewUpdates === "boolean") patch.previewUpdates = input.previewUpdates;
  return patch;
}

/**
 * Where a notification click may take the window: a path inside the app only.
 * @param {unknown} url
 * @param {string} appOrigin
 * @returns {string | null}
 */
export function notificationTarget(url, appOrigin) {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//") || url.includes("\\")) return null;
  try {
    const target = new URL(url, appOrigin);
    return target.origin === appOrigin ? target.toString() : null;
  } catch {
    return null;
  }
}

/**
 * What a second copy of Albarque says when the data folder is already open.
 * Every build (stable, preview, development) uses the same folder and lock,
 * so a different build is told to wait instead of opening the window of the
 * one that is running, which would look like the wrong version started.
 * @param {unknown} running the version that holds the lock
 * @param {unknown} starting what the second copy sent with its request
 * @returns {string | null} a message, or null when it is the same version
 */
export function otherVersionRunningMessage(running, starting) {
  const version = starting && typeof starting === "object" ? /** @type {{ version?: unknown }} */ (starting).version : undefined;
  if (typeof version !== "string" || !version || version === running) return null;
  return `Albarque ${running} is already open with your data. Quit it from the tray (or Cmd+Q) before opening Albarque ${version.slice(0, 40)}: two versions can't use the same mail at once.`;
}
