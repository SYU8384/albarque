// @ts-check
/**
 * The app server (desktop/app-server.mjs), run by the main process as an
 * Electron utility process. Next.js cannot render inside Electron's main
 * process (its response streams fail there with "ArrayBuffer is not
 * detachable"), and a separate process also keeps a server crash from taking
 * the window with it.
 *
 * Protocol over `process.parentPort`:
 *   parent → { type: "start", port, secret, dev, appDir, dataDir }
 *   child  → { type: "ready" } or { type: "failed", message }
 *   parent → { type: "stop" }   child stops background work, closes the server
 *                               and database, then exits.
 *   child  → { type: "notify", title, body, url }   show an OS notification.
 */
import { startServer, stopServer } from "./app-server.mjs";

const parentPort = /** @type {any} */ (process).parentPort;
if (!parentPort) throw new Error("desktop/server.mjs must run as an Electron utility process.");

// Update notifications go to the main process, which shows them through the
// operating system (src/lib/server/updates-notifications.ts).
/** @type {any} */ (globalThis).__albarqueDesktop = {
  notify(/** @type {{ title: string, body: string, url: string }} */ notification) {
    parentPort.postMessage({ type: "notify", title: String(notification.title), body: String(notification.body), url: String(notification.url) });
  }
};

parentPort.on("message", (/** @type {{ data: any }} */ event) => {
  const message = event.data;
  if (message?.type === "start") {
    const { port, secret, encryptionKey, dev, appDir, dataDir } = message;
    startServer({ port, secret, encryptionKey, dev, appDir, dataDir }).then(
      () => parentPort.postMessage({ type: "ready" }),
      (error) => parentPort.postMessage({ type: "failed", message: error instanceof Error ? error.stack ?? error.message : String(error) })
    );
  } else if (message?.type === "stop") {
    void stopServer().finally(() => process.exit(0));
  }
});
