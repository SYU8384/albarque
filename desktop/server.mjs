// @ts-check
/**
 * The app server, run by the main process as an Electron utility process.
 * Next.js cannot render inside Electron's main process (its response streams
 * fail there with "ArrayBuffer is not detachable"), and a separate process
 * also keeps a server crash from taking the window with it.
 *
 * Protocol over `process.parentPort`:
 *   parent → { type: "start", port, secret, dev, appDir, dataDir }
 *   child  → { type: "ready" } or { type: "failed", message }
 *   parent → { type: "stop" }   child stops background work, closes the server
 *                               and database, then exits.
 *   child  → { type: "notify", title, body, url }   show an OS notification.
 */
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { isAllowedRequest, LOOPBACK_HOST } from "./shell.mjs";

/** @typedef {{ type: "start", port: number, secret: string, encryptionKey: string, dev: boolean, appDir: string, dataDir: string }} StartMessage */

const parentPort = /** @type {any} */ (process).parentPort;
if (!parentPort) throw new Error("desktop/server.mjs must run as an Electron utility process.");

/** @type {http.Server | null} */
let server = null;

/** @param {StartMessage} start */
async function startServer(start) {
  process.env.ALBARQUE_DATABASE = "local";
  process.env.ALBARQUE_DATA_DIR = start.dataDir;
  process.env.ALBARQUE_MIGRATIONS_DIR = path.join(start.appDir, "db", "migrations");
  // Code that reads the app's own files uses this, not the working folder,
  // which can't be inside app.asar (src/lib/server/app-root.ts).
  process.env.ALBARQUE_APP_DIR = start.appDir;
  // Run background work in this process (see src/instrumentation.ts).
  process.env.ALBARQUE_DESKTOP = "1";
  // Sends go through the queue: that gives Undo, scheduled sending, and the
  // held list for messages that were due while the app was closed.
  process.env.ALBARQUE_SAFE_SEND_ENABLED ??= "true";
  // The master key, unlocked by the main process from the OS keychain
  // (desktop/keys.mjs). It protects mail credentials and drafts.
  if (Buffer.from(start.encryptionKey ?? "", "base64").length !== 32) throw new Error("The app's encryption key is missing.");
  process.env.ALBARQUE_ENCRYPTION_KEY = start.encryptionKey;
  // OAuth redirects come back to this window's origin.
  process.env.ALBARQUE_APP_URL = `http://localhost:${start.port}`;
  // Mail accounts of every kind, synced by the background work.
  process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL ??= "true";
  process.env.ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS ??= "true";
  await applyBundledOAuthClients(start.appDir);
  // Update notifications go to the main process, which shows them through the
  // operating system (src/lib/server/updates-notifications.ts).
  /** @type {any} */ (globalThis).__albarqueDesktop = {
    notify(/** @type {{ title: string, body: string, url: string }} */ notification) {
      parentPort.postMessage({ type: "notify", title: String(notification.title), body: String(notification.body), url: String(notification.url) });
    }
  };
  if (!start.dev) process.env.NODE_ENV = "production";
  const launch = { port: start.port, secret: start.secret };

  // Imported only now, so next.config.mjs sees local mode.
  const { default: next } = await import("next");
  // Next.js must know the host name the window uses. With any other name it
  // treats its own locale rewrites as external, proxies them back to itself,
  // and the locale redirect then loops.
  const nextApp = next({ dev: start.dev, dir: start.appDir, hostname: "localhost", port: start.port });
  await nextApp.prepare();
  const handle = nextApp.getRequestHandler();
  const upgrade = nextApp.getUpgradeHandler();

  server = http.createServer((req, res) => {
    if (!isAllowedRequest(req.headers, launch)) {
      if (process.env.ALBARQUE_DEBUG_GUARD) {
        console.warn(`refused ${req.method} ${req.url} host=${req.headers.host} cookie=${req.headers.cookie ? "present" : "absent"}`);
      }
      res.writeHead(403, { "Content-Type": "text/plain" }).end("Forbidden");
      return;
    }
    void handle(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    // Development hot reload uses a WebSocket; it needs the same secret.
    if (!isAllowedRequest(req.headers, launch)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    void upgrade(req, socket, head);
  });
  await new Promise((resolve, reject) => {
    server?.once("error", reject);
    // Loopback only: nothing on the network can connect.
    server?.listen(start.port, LOOPBACK_HOST, () => resolve(undefined));
  });
}

/**
 * Albarque's own Google and Microsoft app registrations, unless the
 * environment names others.
 * @param {string} appDir
 */
async function applyBundledOAuthClients(appDir) {
  /** @type {{ google?: { clientId?: string, clientSecret?: string }, microsoft?: { clientId?: string } }} */
  let clients = {};
  try {
    clients = JSON.parse(await readFile(path.join(appDir, "desktop", "oauth-clients.json"), "utf8"));
  } catch {
    // No bundled registrations: Gmail and Outlook show as needing setup.
  }
  /** @param {string} name @param {unknown} value */
  const fill = (name, value) => {
    if (!process.env[name]?.trim() && typeof value === "string" && value.trim()) process.env[name] = value.trim();
  };
  fill("GOOGLE_CLIENT_ID", clients.google?.clientId);
  fill("GOOGLE_CLIENT_SECRET", clients.google?.clientSecret);
  fill("MICROSOFT_CLIENT_ID", clients.microsoft?.clientId);
}

async function stopServer() {
  if (server) {
    const closed = new Promise((resolve) => server?.close(() => resolve(undefined)));
    server.closeAllConnections();
    await closed;
  }
  // Let background work finish its current step before the database closes.
  const drain = /** @type {{ __albarqueBackgroundDrain?: { stop(graceMs?: number): Promise<unknown> } }} */ (globalThis).__albarqueBackgroundDrain;
  await drain?.stop(5_000).catch(() => undefined);
  // Close the database cleanly so the next launch does not need recovery.
  const store = /** @type {{ __albarqueLocalDatabase?: Promise<{ close(): Promise<void> }> }} */ (globalThis);
  const database = await store.__albarqueLocalDatabase?.catch(() => undefined);
  await database?.close();
}

parentPort.on("message", (/** @type {{ data: any }} */ event) => {
  const message = event.data;
  if (message?.type === "start") {
    startServer(message).then(
      () => parentPort.postMessage({ type: "ready" }),
      (error) => parentPort.postMessage({ type: "failed", message: error instanceof Error ? error.stack ?? error.message : String(error) })
    );
  } else if (message?.type === "stop") {
    void stopServer().finally(() => process.exit(0));
  }
});
