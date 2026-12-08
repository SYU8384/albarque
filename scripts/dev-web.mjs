#!/usr/bin/env node
// @ts-check
/**
 * Albarque in a normal browser, with hot reload:
 *
 *   npm run dev:web                    refresh the copy of the app's data when the app is quit, then start
 *   npm run dev:web -- --keep          start with the current copy, without refreshing it
 *   npm run dev:web -- --sync          refresh the copy, and stop if the app is still running
 *   npm run dev:web -- --port 3200     another port (default 3100)
 *   npm run dev:web -- --from <folder> copy from a data folder other than the one found
 *   npm run dev:web -- --background    also sync mail and run background work
 *
 * The data is a copy in ~/.albarque-dev (or ALBARQUE_DEV_DATA_DIR). See CONTRIBUTING.md.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { BROWSER_LOGIN_PATH, startServer, stopServer } from "../desktop/app-server.mjs";
import { appIsRunning, copyAppData, devDataDir, devSecret, findAppDataDir, lockDevData, readAppMasterKey, readSource } from "./dev-data.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @param {string[]} args */
export function parseDevArgs(args) {
  const { values } = parseArgs({
    args,
    options: {
      sync: { type: "boolean", default: false },
      keep: { type: "boolean", default: false },
      background: { type: "boolean", default: false },
      port: { type: "string", default: "3100" },
      from: { type: "string" }
    }
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port <= 1024 || port > 65535) throw new Error("--port needs a number from 1025 to 65535.");
  if (values.sync && values.keep) throw new Error("Use either --sync or --keep, not both.");
  return { sync: Boolean(values.sync), keep: Boolean(values.keep), background: Boolean(values.background), port, from: values.from };
}

/**
 * Whether this run copies the app's data first. --sync and --from always copy, and stop when the app
 * is running. A plain run copies only when there is app data and the app is quit, so it never waits
 * on the app; --keep never copies.
 * @param {{ sync: boolean; keep: boolean; from?: string }} options
 * @param {string | undefined} appData the app's data folder, when one was found
 * @param {boolean} running whether the app has that folder open
 * @returns {"copy" | "skip-running" | "skip"}
 */
export function syncPlan(options, appData, running) {
  if (options.sync || options.from) return "copy";
  if (options.keep || !appData) return "skip";
  return running ? "skip-running" : "copy";
}

async function main() {
  const options = parseDevArgs(process.argv.slice(2));
  const dataDir = devDataDir();
  const unlock = await lockDevData(dataDir);
  try {
    let source = await readSource(dataDir);
    const appData = findAppDataDir(options.from ?? source?.from);
    const plan = syncPlan(options, appData, Boolean(appData) && !options.sync && !options.from && !options.keep && await appIsRunning(appData));
    if (plan === "skip-running") console.log("Albarque is running, so this uses the copy you already have. Quit it and restart dev:web to refresh the copy.");
    if (plan === "copy") {
      const from = appData;
      if (!from) throw new Error("No Albarque data folder found. Name it with --from <folder>.");
      console.log(`Copying ${from}\n     to ${dataDir} …`);
      await copyAppData(from, dataDir);
      source = await readSource(dataDir);
      console.log("Copied. You can reopen Albarque.");
    }

    let encryptionKey;
    if (source) {
      console.log(`Data: copy of ${source.from}, made ${new Date(source.copiedAt).toLocaleString()}`);
      encryptionKey = await readAppMasterKey(source.from);
    } else {
      console.log(`Data: development data in ${dataDir}`);
      if (findAppDataDir()) console.log("      To use your installed app's data, quit Albarque and run npm run dev:web again.");
      encryptionKey = await devSecret(dataDir, "dev-key");
    }

    // The copy holds real sign-ins, so nothing syncs or sends unless asked.
    process.env.ALBARQUE_BACKGROUND = options.background ? "on" : "off";
    console.log(options.background
      ? "Background work: ON. This syncs, sends and spends AI credit on the accounts in this data."
      : "Background work: off (--background to sync mail and send queued messages)");

    const secret = Buffer.from(await devSecret(dataDir, "login-token"), "base64").toString("base64url");
    await startServer({ port: options.port, secret, encryptionKey, dev: true, appDir: APP_DIR, dataDir, browserLogin: true, turbopack: true });
    console.log(`\nOpen once to sign this browser in:\n  http://localhost:${options.port}${BROWSER_LOGIN_PATH}?token=${secret}\n`);
  } catch (error) {
    await stopServer().catch(() => undefined);
    await unlock();
    throw error;
  }

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void stopServer().finally(unlock).finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
