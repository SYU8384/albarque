// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  chooseAppPort,
  isAllowedRequest,
  LAUNCH_HEADER,
  LAUNCH_COOKIE,
  linkTarget,
  newLaunchSecret,
  notificationTarget,
  openServerLog,
  otherVersionRunningMessage,
  parseSettingsPatch,
  readDesktopPreferences,
  writeDesktopPreferences,
  parseProfileArg,
  readCookie,
  resolveDataDir,
  signInReturnPage,
  signInReturnPath,
  signInState
} from "./shell.mjs";

const folders = [];
async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "albarque-shell-"));
  folders.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("openServerLog", () => {
  /** @param {import("node:fs").WriteStream} stream */
  const close = (stream) => new Promise((resolve) => stream.end(resolve));
  it("appends each launch's output to logs/server.log in the data folder", async () => {
    const dir = await tempDir();
    const first = openServerLog(dir, "0.1.4");
    first?.write("[mail-sync] failed\n");
    await close(/** @type {import("node:fs").WriteStream} */ (first));
    const second = openServerLog(dir, "0.1.4");
    await close(/** @type {import("node:fs").WriteStream} */ (second));
    const log = await readFile(path.join(dir, "logs", "server.log"), "utf8");
    expect(log.match(/Albarque 0\.1\.4 started/g)).toHaveLength(2);
    expect(log).toContain("[mail-sync] failed");
  });
  it("starts a fresh log once the old one passes the size limit", async () => {
    const dir = await tempDir();
    const first = openServerLog(dir, "0.1.4", 10);
    first?.write("an old log longer than ten bytes\n");
    await close(/** @type {import("node:fs").WriteStream} */ (first));
    const second = openServerLog(dir, "0.1.4", 10);
    await close(/** @type {import("node:fs").WriteStream} */ (second));
    expect(await readFile(path.join(dir, "logs", "server.log.1"), "utf8")).toContain("an old log");
    expect(await readFile(path.join(dir, "logs", "server.log"), "utf8")).not.toContain("an old log");
  });
  it("never stops the app when the log can't be opened", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "logs"), "a file where the folder should be");
    expect(openServerLog(dir, "0.1.4")).toBeNull();
  });
});

describe("parseProfileArg", () => {
  it("reads both spellings and ignores other arguments", () => {
    expect(parseProfileArg(["electron", "."])).toBeNull();
    expect(parseProfileArg(["electron", ".", "--profile", "demo"])).toBe("demo");
    expect(parseProfileArg(["electron", "--profile=test-2", "."])).toBe("test-2");
  });

  it("refuses names that could leave the profiles folder", () => {
    for (const bad of ["../x", "a/b", "Demo", "", ".hidden", "x".repeat(41)]) {
      expect(() => parseProfileArg(["--profile", bad])).toThrow(/--profile/);
    }
    expect(() => parseProfileArg(["--profile"])).toThrow(/--profile/);
  });
});

describe("resolveDataDir", () => {
  it("uses userData itself, or a folder per profile beneath it", () => {
    expect(resolveDataDir("/data/Albarque", null)).toBe("/data/Albarque");
    expect(resolveDataDir("/data/Albarque", "demo")).toBe(path.join("/data/Albarque", "profiles", "demo"));
  });
});

describe("chooseAppPort", () => {
  it("keeps the same port across launches", async () => {
    const dir = await tempDir();
    const first = await chooseAppPort(dir);
    expect(first).toBeGreaterThan(1024);
    expect(await chooseAppPort(dir)).toBe(first);
    expect(JSON.parse(await readFile(path.join(dir, "desktop.json"), "utf8"))).toEqual({ port: first });
  });

  it("moves to a new port only when the saved one is taken", async () => {
    const dir = await tempDir();
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const taken = blocker.address().port;
    await writeFile(path.join(dir, "desktop.json"), JSON.stringify({ port: taken }));
    try {
      const port = await chooseAppPort(dir);
      expect(port).not.toBe(taken);
      expect(JSON.parse(await readFile(path.join(dir, "desktop.json"), "utf8")).port).toBe(port);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it("replaces an unreadable settings file", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "desktop.json"), "{not json");
    const port = await chooseAppPort(dir);
    expect(JSON.parse(await readFile(path.join(dir, "desktop.json"), "utf8"))).toEqual({ port });
  });
});

describe("isAllowedRequest", () => {
  const secret = newLaunchSecret();
  const launch = { port: 41000, secret };
  const cookie = `theme=dark; ${LAUNCH_COOKIE}=${secret}`;

  it("admits the window's requests on either loopback name", () => {
    expect(isAllowedRequest({ host: "localhost:41000", cookie }, launch, true)).toBe(true);
    expect(isAllowedRequest({ host: "127.0.0.1:41000", cookie }, launch, true)).toBe(true);
  });

  it("refuses requests without this launch's secret", () => {
    expect(isAllowedRequest({ host: "localhost:41000" }, launch, true)).toBe(false);
    expect(isAllowedRequest({ host: "localhost:41000", cookie: `${LAUNCH_COOKIE}=` }, launch, true)).toBe(false);
    expect(isAllowedRequest({ host: "localhost:41000", cookie: `${LAUNCH_COOKIE}=${newLaunchSecret()}` }, launch, true)).toBe(false);
    expect(isAllowedRequest({ host: "localhost:41000", cookie: `${LAUNCH_COOKIE}=${secret.slice(1)}` }, launch, true)).toBe(false);
  });

  it("refuses other host names, which DNS rebinding would use", () => {
    expect(isAllowedRequest({ host: "attacker.example:41000", cookie }, launch, true)).toBe(false);
    expect(isAllowedRequest({ host: "localhost:41001", cookie }, launch, true)).toBe(false);
    expect(isAllowedRequest({ cookie }, launch, true)).toBe(false);
  });

  it("requires the exact-origin desktop header outside browser development", () => {
    expect(isAllowedRequest({host:"localhost:41000",cookie}, launch)).toBe(false);
    expect(isAllowedRequest({host:"localhost:41000",[LAUNCH_HEADER]:secret}, launch)).toBe(true);
    expect(isAllowedRequest({host:"localhost:41001",[LAUNCH_HEADER]:secret}, launch)).toBe(false);
  });

  it("makes a different secret every launch", () => {
    expect(newLaunchSecret()).not.toBe(secret);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("readCookie", () => {
  it("finds a cookie by exact name", () => {
    expect(readCookie("a=1; albarque_launch=x; b=2", "albarque_launch")).toBe("x");
    expect(readCookie("xalbarque_launch=y", "albarque_launch")).toBeUndefined();
    expect(readCookie(undefined, "albarque_launch")).toBeUndefined();
  });
});

describe("linkTarget", () => {
  const origin = "http://localhost:41000";
  it("keeps app pages in the window and sends the rest out or nowhere", () => {
    expect(linkTarget("http://localhost:41000/inbox", origin)).toBe("app");
    expect(linkTarget("https://example.com/page", origin)).toBe("external");
    expect(linkTarget("mailto:someone@example.com", origin)).toBe("external");
    expect(linkTarget("http://localhost:41001/", origin)).toBe("external");
    expect(linkTarget("file:///etc/passwd", origin)).toBe("block");
    expect(linkTarget("javascript:alert(1)", origin)).toBe("block");
    expect(linkTarget("not a url", origin)).toBe("block");
  });
});

describe("desktop preferences", () => {
  it("defaults to keep running in the tray, with the notice not yet shown", async () => {
    expect(await readDesktopPreferences(await tempDir())).toEqual({ closeToTray: true, closeNoticeShown: false, updateChannel: null, locale: null, lastVersion: null });
  });

  it("saves preferences without losing the port", async () => {
    const dir = await tempDir();
    const port = await chooseAppPort(dir);
    await writeDesktopPreferences(dir, { closeToTray: false });
    await writeDesktopPreferences(dir, { closeNoticeShown: true });
    await writeDesktopPreferences(dir, { updateChannel: "dev" });
    await writeDesktopPreferences(dir, { locale: "zh-CN", lastVersion: "0.1.7" });
    expect(await readDesktopPreferences(dir)).toEqual({ closeToTray: false, closeNoticeShown: true, updateChannel: "dev", locale: "zh-CN", lastVersion: "0.1.7" });
    const saved = JSON.parse(await readFile(path.join(dir, "desktop.json"), "utf8"));
    expect(saved.port).toBe(port);
    // 0.1.3 reads only the on/off form.
    expect(saved.previewUpdates).toBe(true);
    await writeDesktopPreferences(dir, { updateChannel: "stable" });
    expect(JSON.parse(await readFile(path.join(dir, "desktop.json"), "utf8")).previewUpdates).toBe(false);
  });

  it("keeps both of two settings saved at the same time", async () => {
    const dir = await tempDir();
    await Promise.all([writeDesktopPreferences(dir, { locale: "ja" }), writeDesktopPreferences(dir, { lastVersion: "0.1.8" })]);
    const saved = await readDesktopPreferences(dir);
    expect([saved.locale, saved.lastVersion]).toEqual(["ja", "0.1.8"]);
  });

  it("reads the update channel from 0.1.3's preview setting", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "desktop.json"), JSON.stringify({ previewUpdates: true }));
    expect((await readDesktopPreferences(dir)).updateChannel).toBe("preview");
    await writeFile(path.join(dir, "desktop.json"), JSON.stringify({ previewUpdates: false }));
    expect((await readDesktopPreferences(dir)).updateChannel).toBe("stable");
    await writeFile(path.join(dir, "desktop.json"), JSON.stringify({ previewUpdates: true, updateChannel: "dev" }));
    expect((await readDesktopPreferences(dir)).updateChannel).toBe("dev");
    await writeFile(path.join(dir, "desktop.json"), JSON.stringify({ updateChannel: "nightly" }));
    expect((await readDesktopPreferences(dir)).updateChannel).toBeNull();
  });

  it("ignores a damaged file", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "desktop.json"), "[1,2");
    expect(await readDesktopPreferences(dir)).toEqual({ closeToTray: true, closeNoticeShown: false, updateChannel: null, locale: null, lastVersion: null });
  });

  it("accepts only known settings with the right kind of value from a page", () => {
    expect(parseSettingsPatch({ closeToTray: false, openAtLogin: true, port: 1, closeNoticeShown: true })).toEqual({ closeToTray: false, openAtLogin: true });
    expect(parseSettingsPatch({ updateChannel: "dev" })).toEqual({ updateChannel: "dev" });
    expect(parseSettingsPatch({ closeToTray: "no", updateChannel: "nightly", previewUpdates: true })).toEqual({});
    expect(parseSettingsPatch({ locale: "ja", lastVersion: "9.9.9" })).toEqual({ locale: "ja" });
    expect(parseSettingsPatch({ locale: "<script>" })).toEqual({});
    expect(parseSettingsPatch(null)).toEqual({});
  });
});

describe("otherVersionRunningMessage", () => {
  it("speaks up only when a different version tried to open the same data", () => {
    expect(otherVersionRunningMessage("0.1.2", { version: "0.1.2" })).toBeNull();
    expect(otherVersionRunningMessage("0.1.2", undefined)).toBeNull();
    expect(otherVersionRunningMessage("0.1.2", { version: 3 })).toBeNull();
    expect(otherVersionRunningMessage("0.1.2", { version: "0.2.0-dev.7" })).toMatch(/^Albarque 0\.1\.2 is already open .* Albarque 0\.2\.0-dev\.7:/);
  });
});

describe("notificationTarget", () => {
  const origin = "http://localhost:4100";
  it("opens app paths in the window", () => {
    expect(notificationTarget("/updates?message=abc", origin)).toBe("http://localhost:4100/updates?message=abc");
  });
  it("refuses anything that could leave the app", () => {
    for (const url of ["https://example.com/", "//example.com/x", "/\\example.com", "javascript:alert(1)", "", 42, null]) {
      expect(notificationTarget(url, origin)).toBeNull();
    }
  });
});

describe("sign-in in the browser", () => {
  const port = 41234;
  const back = (url, extra = {}) => signInReturnPath({ method: "GET", url, host: `localhost:${port}`, ...extra }, port);

  it("hands only a GET to a sign-in return path, with a state, to the window", () => {
    expect(back("/api/email/accounts/oauth/callback?code=c&state=s")).toBe("/api/email/accounts/oauth/callback?code=c&state=s");
    expect(back("/api/email/connectors/gmail/oauth/callback?state=s&error=access_denied")).toBe(
      "/api/email/connectors/gmail/oauth/callback?state=s&error=access_denied"
    );
    expect(back("/api/email/accounts/oauth/callback?code=c")).toBeNull();
    expect(back("/api/email/accounts/oauth/authorize?provider=gmail&state=s")).toBeNull();
    expect(back("/today?state=s")).toBeNull();
    expect(back("/api/email/accounts/oauth/callback?state=s", { method: "POST" })).toBeNull();
  });

  it("refuses other host names, so a rebound DNS name can't reach it", () => {
    expect(back("/api/email/accounts/oauth/callback?state=s", { host: `127.0.0.1:${port}` })).not.toBeNull();
    expect(back("/api/email/accounts/oauth/callback?state=s", { host: `evil.example:${port}` })).toBeNull();
    expect(back("/api/email/accounts/oauth/callback?state=s", { host: "localhost:1" })).toBeNull();
    expect(back("/api/email/accounts/oauth/callback?state=s", { host: undefined })).toBeNull();
  });

  it("reads the state of a provider's sign-in page", () => {
    expect(signInState("https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc")).toBe("abc");
    expect(signInState("https://example.com/")).toBeNull();
    expect(signInState("not a url")).toBeNull();
  });

  it("tells the user to go back to the app, in their language", () => {
    expect(signInReturnPage("ja,en;q=0.8")).toContain("Albarque に戻りました");
    expect(signInReturnPage("zh-CN")).toContain("已返回 Albarque");
    expect(signInReturnPage(undefined)).toContain("Back to Albarque");
  });
});
