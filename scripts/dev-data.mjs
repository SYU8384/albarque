// @ts-check
/**
 * Data for the browser development server (scripts/dev-web.mjs): finds the
 * installed app's data folder, copies it into a development folder, and unlocks
 * the app's master key.
 *
 * The development server never opens the app's own database. Only one process
 * may open a PGlite folder, and unfinished code must not be able to damage
 * real mail.
 */
import { execFileSync } from "node:child_process";
import { createDecipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { cp, lstat, mkdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** What a copy takes from the app's data folder. The rest is Chromium's own. */
const COPIED = ["database", "files", "ai-catalog.json"];
const SOURCE_FILE = "source.json";

/** @param {NodeJS.ProcessEnv} [env] */
export function devDataDir(env = process.env) {
  return path.resolve(env.ALBARQUE_DEV_DATA_DIR || path.join(homedir(), ".albarque-dev"));
}

function isWsl() {
  if (process.platform !== "linux") return false;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

/** The Windows app's data folder as seen from WSL, or null. */
function windowsAppDataFromWsl() {
  try {
    const appData = execFileSync("powershell.exe", ["-NoProfile", "-Command", "$env:APPDATA"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!appData) return null;
    return path.join(execFileSync("wslpath", ["-u", appData], { encoding: "utf8" }).trim(), "Albarque");
  } catch {
    return null;
  }
}

/**
 * Where an installed Albarque may keep its data, most likely first. In WSL the
 * Windows app comes before a Linux one.
 */
export function appDataCandidates({ platform = process.platform, env = process.env, home = homedir(), wsl = isWsl() } = {}) {
  if (platform === "win32") return env.APPDATA ? [path.join(env.APPDATA, "Albarque")] : [];
  if (platform === "darwin") return [path.join(home, "Library", "Application Support", "Albarque")];
  const linux = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Albarque");
  const windows = wsl ? windowsAppDataFromWsl() : null;
  return windows ? [windows, linux] : [linux];
}

/** @param {string} [from] a folder named by the user */
export function findAppDataDir(from) {
  const candidates = from ? [path.resolve(from)] : appDataCandidates();
  return candidates.find((dir) => existsSync(path.join(dir, "database"))) ?? null;
}

/** @param {number} pid */
function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

/**
 * Whether Albarque has this data folder open. Windows holds `lockfile` and
 * deletes it on exit; macOS and Linux keep a `SingletonLock` link naming the
 * process, which can outlive a crash.
 * @param {string} dir
 */
export async function appIsRunning(dir) {
  try {
    await lstat(path.join(dir, "lockfile"));
    return true;
  } catch (error) {
    // Any other error means the file is there but locked.
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") return true;
  }
  try {
    const pid = Number((await readlink(path.join(dir, "SingletonLock"))).split("-").pop());
    return Number.isInteger(pid) && pid > 0 && processIsAlive(pid);
  } catch {
    return false;
  }
}

/** @param {string} target */
export async function readSource(target) {
  try {
    const value = JSON.parse(await readFile(path.join(target, SOURCE_FILE), "utf8"));
    return typeof value?.from === "string" ? /** @type {{ from: string, copiedAt: string }} */ (value) : null;
  } catch {
    return null;
  }
}

/**
 * Replaces the development data with a copy of the app's data. The app must be
 * closed, or the database would be copied mid-write.
 * @param {string} source
 * @param {string} target
 * @param {{ prepare?: (databaseDir: string) => Promise<void> }} [options]
 *   `prepare` changes the copied database before it replaces the old one.
 */
export async function copyAppData(source, target, { prepare = cancelQueuedSends } = {}) {
  if (path.resolve(source) === path.resolve(target)) throw new Error("The development folder can't be the app's own data folder.");
  const quit = `Albarque is running. Quit it (right-click its tray or menu bar icon, then Quit), run this again, and reopen it once the copy is done.\n  Data folder: ${source}`;
  if (await appIsRunning(source)) throw new Error(quit);

  await mkdir(target, { recursive: true, mode: 0o700 });
  const staging = path.join(target, "incoming");
  await rm(staging, { recursive: true, force: true });
  try {
    await mkdir(staging);
    for (const name of COPIED) {
      const from = path.join(source, name);
      if (existsSync(from)) await cp(from, path.join(staging, name), { recursive: true });
    }
    if (await appIsRunning(source)) throw new Error(quit);
    await prepare(path.join(staging, "database"));
    for (const name of COPIED) {
      await rm(path.join(target, name), { recursive: true, force: true });
      if (existsSync(path.join(staging, name))) await rename(path.join(staging, name), path.join(target, name));
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await writeFile(path.join(target, SOURCE_FILE), JSON.stringify({ from: source, copiedAt: new Date().toISOString() }, null, 2) + "\n");
}

/**
 * Mail waiting in the app's send queue must go out once, from the app. Cancel
 * it in the copy, so the development server can never send it a second time.
 * @param {string} databaseDir
 */
export async function cancelQueuedSends(databaseDir) {
  const [{ PGlite }, { pg_trgm }, { pgcrypto }, { vector }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite/contrib/pg_trgm"),
    import("@electric-sql/pglite/contrib/pgcrypto"),
    import("@electric-sql/pglite-pgvector")
  ]);
  const pg = await PGlite.create({ dataDir: databaseDir, extensions: { pg_trgm, pgcrypto, vector } });
  try {
    const { rows } = await pg.query("select to_regclass('public.email_send_queue') is not null as ok");
    if (/** @type {{ ok: boolean }} */ (rows[0]).ok) {
      await pg.query("update public.email_send_queue set state='cancelled', completed_at=now() where state in ('pending','claimed','held')");
    }
  } finally {
    await pg.close();
  }
}

/**
 * Chromium's CBC format, used by Electron's safeStorage on macOS and Linux.
 * @param {Buffer} blob
 * @param {string} password
 * @param {number} iterations
 */
function decryptCbc(blob, password, iterations) {
  const key = pbkdf2Sync(password, "saltysalt", iterations, 16, "sha1");
  const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]).toString("utf8");
}

/**
 * Chromium's GCM format on Windows: "v10", a 12-byte nonce, the text, a 16-byte tag.
 * @param {Buffer} blob
 * @param {Buffer} key
 */
export function decryptGcm(blob, key) {
  const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(3, 15), { authTagLength: 16 });
  decipher.setAuthTag(blob.subarray(-16));
  return Buffer.concat([decipher.update(blob.subarray(15, -16)), decipher.final()]).toString("utf8");
}

/**
 * The key Chromium encrypts with on Windows, unprotected by Windows itself for
 * the signed-in user. Works from Windows and from WSL.
 * @param {string} dir
 */
async function windowsStorageKey(dir) {
  const state = JSON.parse(await readFile(path.join(dir, "Local State"), "utf8"));
  const protectedKey = Buffer.from(state.os_crypt.encrypted_key, "base64").subarray("DPAPI".length);
  const script = "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: protectedKey.toString("base64"), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"]
  });
  return Buffer.from(out.trim(), "base64");
}

/** @param {string} command @param {string[]} args */
function secretFrom(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * The installed app's master key, read the way the app itself saved it
 * (desktop/keys.mjs). Held in memory only; never written anywhere.
 * @param {string} dir the app's data folder
 */
export async function readAppMasterKey(dir) {
  const saved = JSON.parse(await readFile(path.join(dir, "keys.json"), "utf8"));
  if (saved?.version !== 1 || typeof saved.key !== "string") throw new Error("Unrecognised keys.json.");
  let key = saved.key;
  if (saved.encrypted !== false) {
    const blob = Buffer.from(saved.key, "base64");
    const version = blob.subarray(0, 3).toString();
    // A Windows data folder has an os_crypt key in "Local State"; others don't.
    const state = existsSync(path.join(dir, "Local State")) ? JSON.parse(await readFile(path.join(dir, "Local State"), "utf8")) : null;
    if (state?.os_crypt?.encrypted_key) key = decryptGcm(blob, await windowsStorageKey(dir));
    else if (process.platform === "darwin") key = decryptCbc(blob, secretFrom("security", ["find-generic-password", "-w", "-s", "Albarque Safe Storage"]), 1003);
    else if (version === "v11") key = decryptCbc(blob, secretFrom("secret-tool", ["lookup", "application", "Albarque"]), 1);
    else key = decryptCbc(blob, "peanuts", 1);
  }
  if (Buffer.from(key, "base64").length !== 32) throw new Error("The app's key could not be read.");
  return key;
}

/**
 * A random value kept in the development folder: the key for development data
 * that was never copied from an app, and the browser sign-in token.
 * @param {string} target
 * @param {string} name
 */
export async function devSecret(target, name) {
  const file = path.join(target, name);
  try {
    return (await readFile(file, "utf8")).trim();
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
  }
  const value = randomBytes(32).toString("base64");
  await mkdir(target, { recursive: true, mode: 0o700 });
  await writeFile(file, value + "\n", { mode: 0o600 });
  return value;
}

/**
 * Stops two development servers from opening one database.
 * @param {string} target
 * @returns {Promise<() => Promise<void>>} releases the lock
 */
export async function lockDevData(target) {
  const file = path.join(target, "dev-server.pid");
  await mkdir(target, { recursive: true, mode: 0o700 });
  const pid = Number(await readFile(file, "utf8").catch(() => ""));
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && processIsAlive(pid)) {
    throw new Error(`Another development server (process ${pid}) is using ${target}. Stop it, or set ALBARQUE_DEV_DATA_DIR to another folder.`);
  }
  await writeFile(file, String(process.pid));
  return () => rm(file, { force: true });
}
