// @vitest-environment node
import { createCipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { answerBrowserLogin, BROWSER_LOGIN_PATH } from "../desktop/app-server.mjs";
import { appDataCandidates, copyAppData, decryptGcm, lockDevData, readAppMasterKey, readSource } from "./dev-data.mjs";
import { parseDevArgs, syncPlan } from "./dev-web.mjs";

const folders = [];
async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "albarque-dev-"));
  folders.push(dir);
  return dir;
}

async function appFolder() {
  const dir = await tempDir();
  await mkdir(path.join(dir, "database"));
  await writeFile(path.join(dir, "database", "PG_VERSION"), "17");
  await writeFile(path.join(dir, "keys.json"), "{}");
  return dir;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("dev:web options", () => {
  it("defaults to port 3100 with background work off", () => {
    expect(parseDevArgs([])).toEqual({ sync: false, keep: false, background: false, port: 3100, from: undefined });
    expect(parseDevArgs(["--keep"])).toMatchObject({ keep: true });
    expect(() => parseDevArgs(["--sync", "--keep"])).toThrow(/--keep/);
    expect(parseDevArgs(["--sync", "--port", "3200", "--from", "x"])).toMatchObject({ sync: true, port: 3200, from: "x" });
    expect(() => parseDevArgs(["--port", "80"])).toThrow(/--port/);
    expect(() => parseDevArgs(["--nope"])).toThrow();
  });

  it("refreshes the copy on a plain run only when the app is quit", () => {
    const plain = { sync: false, keep: false };
    expect(syncPlan(plain, "/app", false)).toBe("copy");
    expect(syncPlan(plain, "/app", true)).toBe("skip-running");
    expect(syncPlan(plain, undefined, false)).toBe("skip");
    expect(syncPlan({ ...plain, keep: true }, "/app", false)).toBe("skip");
    expect(syncPlan({ ...plain, sync: true }, "/app", true)).toBe("copy");
    expect(syncPlan({ ...plain, from: "/other" }, undefined, false)).toBe("copy");
  });

  it("looks for the app's data in each system's folder", () => {
    expect(appDataCandidates({ platform: "darwin", env: {}, home: "/h", wsl: false })).toEqual([path.join("/h", "Library", "Application Support", "Albarque")]);
    expect(appDataCandidates({ platform: "linux", env: {}, home: "/h", wsl: false })).toEqual([path.join("/h", ".config", "Albarque")]);
    expect(appDataCandidates({ platform: "win32", env: { APPDATA: "/a" }, home: "/h", wsl: false })).toEqual([path.join("/a", "Albarque")]);
  });
});

describe("copying the app's data", () => {
  it("copies the database but not the key, and records the source", async () => {
    const source = await appFolder();
    const target = await tempDir();
    await copyAppData(source, target, { prepare: async () => {} });
    expect(await readFile(path.join(target, "database", "PG_VERSION"), "utf8")).toBe("17");
    expect(existsSync(path.join(target, "keys.json"))).toBe(false);
    expect((await readSource(target))?.from).toBe(source);
  });

  it("refuses while the app is open, keeping the old copy", async () => {
    const source = await appFolder();
    const target = await tempDir();
    await writeFile(path.join(source, "lockfile"), "");
    await expect(copyAppData(source, target, { prepare: async () => {} })).rejects.toThrow(/Albarque is running/);
    expect(existsSync(path.join(target, "database"))).toBe(false);
  });

  it("keeps the old copy when preparing the new one fails", async () => {
    const source = await appFolder();
    const target = await tempDir();
    await copyAppData(source, target, { prepare: async () => {} });
    await writeFile(path.join(source, "database", "PG_VERSION"), "18");
    await expect(copyAppData(source, target, { prepare: async () => { throw new Error("no"); } })).rejects.toThrow("no");
    expect(await readFile(path.join(target, "database", "PG_VERSION"), "utf8")).toBe("17");
  });

  it("never treats the app's own folder as the development folder", async () => {
    const source = await appFolder();
    await expect(copyAppData(source, source)).rejects.toThrow(/own data folder/);
  });

  it("lets one development server use a folder", async () => {
    const target = await tempDir();
    await writeFile(path.join(target, "dev-server.pid"), String(process.ppid));
    await expect(lockDevData(target)).rejects.toThrow(/Another development server/);
  });
});

describe("the app's key", () => {
  it("reads a key saved without encryption", async () => {
    const dir = await tempDir();
    const key = randomBytes(32).toString("base64");
    await writeFile(path.join(dir, "keys.json"), JSON.stringify({ version: 1, encrypted: false, key }));
    expect(await readAppMasterKey(dir)).toBe(key);
  });

  it("decrypts Chromium's Windows format", () => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const body = Buffer.concat([cipher.update("secret", "utf8"), cipher.final()]);
    expect(decryptGcm(Buffer.concat([Buffer.from("v10"), nonce, body, cipher.getAuthTag()]), key)).toBe("secret");
  });
});

describe("browser sign-in", () => {
  const launch = { port: 3100, secret: "s3cret" };
  function ask(url, host = "localhost:3100") {
    const reply = { status: 0, headers: {} };
    const res = { writeHead(status, headers) { Object.assign(reply, { status, headers }); return this; }, end() {} };
    const handled = answerBrowserLogin({ url, headers: { host } }, res, launch);
    return { handled, ...reply };
  }

  it("sets the cookie only for the right token on a loopback host", () => {
    expect(ask(`${BROWSER_LOGIN_PATH}?token=s3cret`)).toMatchObject({ handled: true, status: 303 });
    expect(ask(`${BROWSER_LOGIN_PATH}?token=s3cret`).headers["Set-Cookie"]).toContain("albarque_launch=s3cret; Path=/; HttpOnly; SameSite=Strict");
    expect(ask(`${BROWSER_LOGIN_PATH}?token=wrong`)).toMatchObject({ status: 403 });
    expect(ask(`${BROWSER_LOGIN_PATH}?token=s3cret`, "evil.example:3100")).toMatchObject({ status: 403 });
    expect(ask("/inbox").handled).toBe(false);
  });
});
