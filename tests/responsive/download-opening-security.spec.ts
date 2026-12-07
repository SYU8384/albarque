import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";

let script: string;
const origin = "https://downloads-security.fixture";
const attack = `<html><body><script>localStorage.setItem("attachment-executed", localStorage.getItem("alpha-session") || "executed"); fetch("/api/attachment-canary");</script></body></html>`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=", "base64");

test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json";
import {ToastProvider} from "./src/components/primitives/Toast";
import {DownloadProvider,useDownload} from "./src/components/downloads/DownloadProvider";
const params = new URLSearchParams(location.search);
// Only the OS picker is replaced: save/read the actual response bytes using a File.
window.showSaveFilePicker = async () => {
 const chunks = []; let reads = 0;
 return { createWritable: async () => ({write: async chunk => chunks.push(chunk), close: async () => {}, abort: async () => {chunks.length=0;}}),
 getFile: async () => { const replaced = ++reads > 1 && params.has("reopenName"); return new File(replaced ? [params.get("replacementBody")] : chunks, replaced ? params.get("reopenName") : params.get("name"), {type: replaced ? params.get("reopenType") : params.get("type")}); } };
};
function Trigger(){const start=useDownload();return <button onClick={()=>start("/api/email/messages/m/attachments/a",params.get("name"))}>Download attachment</button>;}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en}><ToastProvider><DownloadProvider userId="alpha-user"><Trigger/></DownloadProvider></ToastProvider></NextIntlClientProvider>);
` }, bundle: true, write: false, outdir: "out", platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '\"production\"' } });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
});

async function download(page: Page, name: string, type: string, body: string | Buffer, reopen?: {name: string; type: string}) {
  const requests: string[] = [];
  await page.route(origin + "/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/attachment-canary") { requests.push(path); return route.fulfill({body: "canary"}); }
    if (path === "/api/email/messages/m/attachments/a") return route.fulfill({body, contentType: type, headers: {"Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff"}});
    return route.fulfill({contentType: "text/html", body: '<main id="root"></main>'});
  });
  const params = new URLSearchParams({name, type, ...(reopen ? {reopenName: reopen.name, reopenType: reopen.type, replacementBody: attack} : {})});
  await page.goto(origin + "/?" + params);
  await page.evaluate(() => localStorage.setItem("alpha-session", "synthetic-session"));
  await page.addScriptTag({content: script});
  await page.getByRole("button", {name: "Download attachment"}).click();
  await expect(page.getByText("Downloaded", {exact: true})).toBeVisible();
  return requests;
}

for (const [name, type] of [["invoice.html", "text/html"], ["invoice.svg", "image/svg+xml"], ["invoice.xml", "application/xml"], ["invoice.png", "image/png"], ["invoice.pdf", "application/pdf"], ["invoice.bin", "application/octet-stream"]]) {
  test(`${name} attachment cannot execute as the app`, async ({page, context}) => {
    const payload = type === "image/svg+xml"
      ? `<svg xmlns="http://www.w3.org/2000/svg" onload="localStorage.setItem('attachment-executed',localStorage.getItem('alpha-session'));fetch('/api/attachment-canary')"/>`
      : attack;
    const requests = await download(page, name, type, payload);
    const open = page.getByRole("button", {name: name, exact: true});
    // On the vulnerable implementation this drives the actual popup and script execution.
    if (await open.isVisible()) {
      const popupPromise = context.waitForEvent("page");
      await open.click();
      const popup = await popupPromise;
      await popup.waitForLoadState("domcontentloaded");
    }
    expect(await page.evaluate(() => localStorage.getItem("attachment-executed"))).toBeNull();
    expect(requests).toEqual([]);
    await expect(open).toHaveCount(0);
  });
}

test("plain text containing HTML is displayed as inert text", async ({page, context}) => {
  const requests = await download(page, "source.txt", "text/plain", attack);
  const popupPromise = context.waitForEvent("page");
  await page.getByRole("button", {name: "source.txt", exact: true}).click();
  const popup = await popupPromise;
  await expect(popup.locator("pre")).toHaveText(attack);
  await expect(popup.locator("script")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("attachment-executed"))).toBeNull();
  expect(requests).toEqual([]);
});

test("PNG still opens as an image", async ({page, context}) => {
  await download(page, "photo.png", "image/png", png);
  const popupPromise = context.waitForEvent("page");
  await page.getByRole("button", {name: "photo.png", exact: true}).click();
  const popup = await popupPromise;
  await expect(popup.locator("img")).toBeVisible();
  await expect.poll(() => popup.locator("img").evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
});

test("a file replaced with HTML after saving cannot execute when reopened", async ({page, context}) => {
  const requests = await download(page, "photo.png", "image/png", png, {name: "changed.html", type: "text/html"});
  const pages = context.pages().length;
  await page.getByRole("button", {name: "photo.png", exact: true}).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect.poll(() => context.pages().length).toBe(pages);
  expect(await page.evaluate(() => localStorage.getItem("attachment-executed"))).toBeNull();
  expect(requests).toEqual([]);
});
