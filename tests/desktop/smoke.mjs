// Launches the desktop app on a throwaway profile and checks that it starts,
// opens the app without a sign-in, keeps its data, and refuses requests that
// do not come from its own window. It also checks the background work starts,
// that closing the window keeps the app running, that an AI provider can be
// saved and survives a restart, and reports memory use.
// Run with `npm run desktop:smoke`; see launch() for testing a packaged build.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// CI's isolated disposable profile may run without a desktop keychain.
process.env.ALBARQUE_ALLOW_WEAK_STORAGE = "1";
const profile = `smoke-${process.pid}`;
const extraArgs = process.env.ALBARQUE_SMOKE_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? [];
let output = "";
const fakeProviderCalls = [];
let savedAiAddress;

async function launch(temporary = false) {
  const profileArgs = temporary ? ["--temporary-session"] : ["--profile", profile];
  // ALBARQUE_SMOKE_EXECUTABLE runs a packaged build (one made with
  // ALBARQUE_SMOKE_BUILD=1) instead of the app in this folder.
  const executablePath = process.env.ALBARQUE_SMOKE_EXECUTABLE;
  const electronApp = await electron.launch(executablePath
    ? { executablePath, args: [...extraArgs, ...profileArgs], timeout: 240_000 }
    : { cwd: appDir, args: [...extraArgs, ".", ...profileArgs], timeout: 240_000 });
  electronApp.process().stdout?.on("data", (chunk) => {
    output += chunk;
    if (process.env.ALBARQUE_SMOKE_VERBOSE) process.stdout.write(`[app] ${chunk}`);
  });
  if (process.env.ALBARQUE_SMOKE_VERBOSE) {
    electronApp.process().stderr?.on("data", (chunk) => process.stderr.write(`[app] ${chunk}`));
  }
  // A small "Starting Albarque…" window (desktop/status-window.mjs) opens
  // first; the app's own window is the one that loads the local server.
  const window = await appWindow(electronApp);
  window.on("console", (message) => {
    if (process.env.ALBARQUE_SMOKE_VERBOSE) console.log(`[window] ${message.type()}: ${message.text()}`);
  });
  const dataDir = await electronApp.evaluate(({ app }) => app.getPath("userData"));
  return { electronApp, window, dataDir };
}

/** @param {import("playwright").ElectronApplication} app */
async function appWindow(app, timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = app.windows().find((page) => /^http:\/\/localhost:\d+\//.test(page.url()));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No app window opened; windows: ${app.windows().map((page) => page.url().slice(0, 60)).join(", ")}`);
}

/** @param {() => boolean | Promise<boolean>} check @param {string} what */
async function waitFor(check, what, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await Promise.resolve(check()).catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out: ${what}`);
}

let dataDir;
let electronApp;
try {
  const first = await launch();
  ({ electronApp, dataDir } = first);
  const { window } = first;
  assert.ok(dataDir.endsWith(path.join("profiles", profile)), `profile data folder: ${dataDir}`);

  await window.waitForURL(/^http:\/\/localhost:\d+\/(inbox|today|onboarding)/,{ timeout: 240_000 }).catch((error) => {
    throw new Error(`The window stayed at ${window.url()}`, { cause: error });
  });
  const origin = new URL(window.url()).origin;
  console.log(`window opened at ${window.url()}`);

  const inside = await window.evaluate(async () => {
    const saved = await fetch("/api/account/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Smoke test" })
    });
    const profileResponse = await fetch("/api/account/profile");
    return { saved: saved.status, status: profileResponse.status, body: await profileResponse.json() };
  });
  assert.deepEqual(inside, { saved: 200, status: 200, body: { displayName: "Smoke test" } });
  console.log("the window reaches the API as the local user");

  // Your own AI provider (4f-ii): none at first, and a provider that cannot be
  // reached is refused without saving anything. A fake OpenAI-compatible server
  // on this computer is then tested and saved, through the real adapter.
  const ai = await window.evaluate(async () => {
    const before = await (await fetch("/api/workspace/ai-provider")).json();
    const save = await fetch("/api/workspace/ai-provider", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "compatible", baseUrl: "http://127.0.0.1:9/v1", model: "smoke-model" })
    });
    const after = await (await fetch("/api/workspace/ai-provider")).json();
    const catalog = await (await fetch("/api/workspace/ai-provider/catalog")).json();
    const zen = await (await fetch("/api/workspace/ai-provider/catalog?provider=opencode")).json();
    return {
      before, save: save.status, error: (await save.json()).error, after,
      providers: catalog.providers.slice(0, 3).map((provider) => provider.id), zenModels: zen.models.length > 0,
    };
  });
  assert.deepEqual(ai, {
    before: { configured: false }, save: 503, error: "unreachable", after: { configured: false },
    providers: ["openai", "anthropic", "openrouter"], zenModels: true,
  });
  const fakeProvider = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      fakeProviderCalls.push({ path: request.url, model: JSON.parse(body || "{}").model, authorization: request.headers.authorization });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"ok": true}' }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((resolve) => fakeProvider.listen(0, "127.0.0.1", resolve));
  const fakeAddress = `http://127.0.0.1:${fakeProvider.address().port}/v1`;
  try {
    const saved = await window.evaluate(async (baseUrl) => {
      const response = await fetch("/api/workspace/ai-provider", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "compatible", baseUrl, apiKey: "smoke-key", model: "smoke-model" })
      });
      return { status: response.status, body: await response.json() };
    }, fakeAddress);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { checkedAt, keyHint, ...rest } = saved.body;
    assert.deepEqual(rest, { configured: true, provider: "compatible", providerName: null, baseUrl: fakeAddress, model: "smoke-model", taskModels: {}, toolCall: null, health: "working", errorCode: null });
    assert.ok(checkedAt && keyHint && !keyHint.includes("smoke-key"), "the key is never sent back whole");
    assert.deepEqual(fakeProviderCalls[0], { path: "/v1/chat/completions", model: "smoke-model", authorization: "Bearer smoke-key" });
  } finally {
    fakeProvider.close();
  }
  savedAiAddress = fakeAddress;
  console.log("ai provider settings refuse an unreachable provider and save a working one");

  // A compatible server has no search of its own, so search waits for a key.
  const search = await window.evaluate(async () => {
    const status = await fetch("/api/workspace/web-search");
    const badKey = await fetch("/api/workspace/web-search", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "brave", apiKey: "has space" }) });
    return { status: status.status, body: await status.json(), badKey: badKey.status };
  });
  assert.deepEqual(search, { status: 200, body: { mode: "none", keyProvider: null, keyHint: null }, badKey: 400 });
  console.log("web search settings report no search without a key");

  // Live updates: a change saved by the app reaches an open event stream.
  const live = await window.evaluate(() => new Promise((resolve, reject) => {
    const source = new EventSource("/api/changes?tables=email_labels");
    const timer = setTimeout(() => { source.close(); reject(new Error("no live update within 20s")); }, 20_000);
    source.addEventListener("ready", () => {
      void fetch("/api/email/labels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Smoke live", applicationMode: "manual" }) });
    });
    source.addEventListener("change", (event) => {
      clearTimeout(timer);
      source.close();
      const change = JSON.parse(event.data);
      resolve({ table: change.table, eventType: change.eventType });
    });
  }));
  assert.deepEqual(live, { table: "email_labels", eventType: "INSERT" });
  console.log("live updates reach the window");

  const outside = await fetch(`${origin}/api/account/profile`);
  assert.equal(outside.status, 403, "a request without the launch secret is refused");
  const forged = await fetch(`${origin}/api/account/profile`, { headers: { cookie: "albarque_launch=guess" } });
  assert.equal(forged.status, 403, "a wrong secret is refused");
  console.log("requests from outside the window are refused");

  assert.ok(existsSync(path.join(dataDir, "database")), "database folder exists");
  const keys = JSON.parse(await readFile(path.join(dataDir, "keys.json"), "utf8"));
  assert.equal(keys.version, 1, "the master key is saved");

  await waitFor(() => output.includes("[background-drain] started"), "background work starts with the app");
  console.log("background work started");

  const settings = await window.evaluate(() => /** @type {any} */ (window).albarqueDesktop.getSettings());
  assert.equal(typeof settings.platform, "string");
  if (process.platform !== "darwin") assert.equal(settings.closeToTray, true, "keeps running in the tray by default");
  console.log(`desktop settings: ${JSON.stringify(settings)}`);
  // A test profile never updates itself, but asking must still answer.
  assert.equal(settings.update?.status, "unsupported");
  const checked = await window.evaluate(() => /** @type {any} */ (window).albarqueDesktop.checkForUpdates());
  assert.equal(checked.update.status, "unsupported");
  console.log(`updates: ${checked.update.reason}`);
  assert.equal(keys.encrypted, settings.keyProtection !== "none", "the key file is encrypted whenever the system can encrypt it");

  // Let the first round of background work settle, then measure.
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.ALBARQUE_SMOKE_IDLE_MS ?? 20_000)));
  const memory = await electronApp.evaluate(({ app }) => app.getAppMetrics().map((metric) => ({ type: metric.type, kb: metric.memory.workingSetSize })));
  const total = memory.reduce((sum, metric) => sum + metric.kb, 0);
  console.log(`memory (working set): ${Math.round(total / 1024)} MB in all; ${memory.map((metric) => `${metric.type} ${Math.round(metric.kb / 1024)} MB`).join(", ")}`);

  if (process.platform !== "darwin") {
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    const after = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()));
    assert.deepEqual(after, [false], "closing the window hides it and the app keeps running");
    await waitFor(async () => JSON.parse(await readFile(path.join(dataDir, "desktop.json"), "utf8")).closeNoticeShown === true, "the first close explains how to quit");
    const stillServing = await fetch(`${origin}/api/account/profile`);
    assert.equal(stillServing.status, 403, "the server is still running behind its guard");
    console.log("closing the window keeps the app running in the tray");
  }
  await electronApp.close();
  electronApp = undefined;

  const second = await launch();
  electronApp = second.electronApp;
  await second.window.waitForURL(/^http:\/\/localhost:\d+\/(inbox|today|onboarding)/,{ timeout: 240_000 });
  assert.equal(new URL(second.window.url()).origin, origin, "the app keeps its port, and so its browser storage");
  const kept = await second.window.evaluate(async () => (await fetch("/api/account/profile")).json());
  assert.deepEqual(kept, { displayName: "Smoke test" });
  const keptAi = await second.window.evaluate(async () => (await fetch("/api/workspace/ai-provider")).json());
  assert.deepEqual({ configured: keptAi.configured, baseUrl: keptAi.baseUrl, model: keptAi.model }, { configured: true, baseUrl: savedAiAddress, model: "smoke-model" }, "the AI provider survives a restart");
  const stale = await fetch(`${origin}/api/account/profile`, { headers: { cookie: "albarque_launch=" } });
  assert.equal(stale.status, 403);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "keys.json"), "utf8")), keys, "the same master key is used after a restart");
  console.log("data, origin, master key and AI provider survive a restart");
  await electronApp.close();
  electronApp = undefined;

  const temporary = await launch(true);
  electronApp = temporary.electronApp;
  await temporary.window.waitForURL(/^http:\/\/localhost:\d+\/(inbox|today|onboarding)/, { timeout: 240_000 });
  const tempSettings = await temporary.window.evaluate(() => window.albarqueDesktop.getSettings());
  assert.equal(tempSettings.keyProtection, "session");
  assert.equal(tempSettings.dataFolder, path.join(temporary.dataDir, "workspace"));
  assert.notEqual(tempSettings.dataFolder, dataDir);
  assert.deepEqual(await temporary.window.evaluate(async () => (await fetch("/api/workspace/ai-provider")).json()), { configured: false });
  assert.equal(existsSync(path.join(tempSettings.dataFolder, "database")), false);
  assert.equal(existsSync(path.join(tempSettings.dataFolder, "keys.json")), false);
  await electronApp.close();
  electronApp = undefined;
  assert.equal(existsSync(tempSettings.dataFolder), false);
  console.log("temporary session uses an isolated in-memory database and key, and removes its workspace on quit");
  console.log("desktop smoke test passed");
} finally {
  await electronApp?.close().catch(() => undefined);
  if (dataDir && dataDir.includes(`${path.sep}profiles${path.sep}smoke-`)) await rm(dataDir, { recursive: true, force: true });
}
