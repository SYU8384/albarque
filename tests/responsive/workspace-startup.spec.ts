import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import { useState, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { PrimarySurfaceHost } from "./src/components/manager-workspace/PrimarySurfaceHost";
import { useWorkspaceContent } from "./src/components/manager-desk/use-workspace-content";
import { navigateClient } from "./src/lib/client-navigation";
import { initialWorkspace } from "./src/lib/sample-workspace";
import en from "./messages/en.json"; import ja from "./messages/ja.json"; import zh from "./messages/zh-CN.json";
const locale = new URL(location.href).searchParams.get("locale") || "en";
window.contentRequests=0;
window.fetch=(input)=>{if(String(input).includes("projection=content")){window.contentRequests++;return new Promise(resolve=>{window.resolveContent=()=>resolve(Response.json({ownerId:"fixture-owner",content:{notes:[{id:"loaded",title:"Loaded research note"}],noteFolders:[],memoryCandidates:[],memoryFacts:[],chatMessages:[],sessionItems:{}}}));window.failContent=()=>resolve(Response.json({ownerId:"fixture-owner",error:"unavailable"},{status:503}));});}return Promise.resolve(Response.json({}));};
function App(){const [workspace,setWorkspace]=useState({...initialWorkspace,notes:[]});const content=useWorkspaceContent("fixture-owner",workspace,true,setWorkspace);window.fixtureManager={workspaceContentState:content.state,ensureWorkspaceContent:content.ensure};window.fixtureWorkspace=workspace;return <NextIntlClientProvider locale={locale} messages={locale==='ja'?ja:locale==='zh-CN'?zh:en}><nav><button onClick={()=>navigateClient('/inbox')}>Inbox</button><button onClick={()=>navigateClient('/knowledge')}>Knowledge</button></nav><PrimarySurfaceHost><p>Other page</p></PrimarySurfaceHost></NextIntlClientProvider>;}
createRoot(document.getElementById('root')).render(<App/>);
` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "workspace-fixture", setup(builder) {
      builder.onResolve({ filter: /MailingListsPage$/ }, () => ({ path: "unused", namespace: "fixture" }));
      builder.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "manager-context", namespace: "fixture" }));
      builder.onResolve({ filter: /primary-surface-loaders$/ }, () => ({ path: "surfaces", namespace: "fixture" }));
      builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
      builder.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "dynamic", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ resolveDir: process.cwd(), loader: "jsx", contents: args.path === "unused" ? "export const MailingListsPage=()=>null;" : args.path === "manager-context" ? 'export const useOptionalManagerWorkspace=()=>window.fixtureManager;'
        : args.path === "navigation" ? 'export const usePathname=()=>location.pathname; export const useSearchParams=()=>new URLSearchParams(location.search);'
        : args.path === "dynamic" ? 'import {lazy,Suspense,createElement} from "react";export default function dynamic(loader,options){const Component=lazy(()=>loader().then(defaultExport=>({default:defaultExport})));return props=>createElement(Suspense,{fallback:createElement(options.loading)},createElement(Component,props));}'
        : 'import {createElement as h} from "react";const Empty=()=>null;const Inbox=()=>h("input",{"aria-label":"Retained draft"});const Knowledge=()=>h("div",null,...window.fixtureWorkspace.notes.map(note=>h("p",{key:note.id},note.title)));export const loadChatRouteSurface=async()=>({ChatRouteSurface:Empty,UpdatesRouteSurface:Empty});export const loadInboxRouteSurface=async()=>({InboxRouteSurface:Inbox});export const loadProjectsSurface=async()=>({ProjectsSurface:Empty});export const loadCalendarRouteSurface=async()=>({CalendarRouteSurface:Empty});export const loadReviewRouteSurface=async()=>({LegacyReviewRedirect:Empty});export const loadTodayRouteSurface=async()=>({GlobalTodaySurface:Empty});export const loadWorkspaceRouteSurfaces=async()=>({KnowledgeRouteSurface:Knowledge,RelationshipsRouteSurface:Empty});' }));
    } }] });
  script = result.outputFiles[0].text;
});
for (const width of [390, 1280]) for (const locale of ["en", "ja", "zh-CN"]) {
  const retry = locale === "ja" ? "再試行" : locale === "zh-CN" ? "重试" : "Retry";
  async function open(page: import("@playwright/test").Page, path: string) {
    await page.setViewportSize({ width, height: 850 });
    await page.route("https://startup-fixture.test/**", route => route.fulfill({ contentType: "text/html", body: `<style>${readFileSync("src/app/globals.css", "utf8")}body{margin:0;padding:16px}input{max-width:100%}nav{display:flex;gap:8px;margin-bottom:16px}</style><div id="root"></div>` }));
    await page.goto(`https://startup-fixture.test/${path}?locale=${locale}`);
    await page.addScriptTag({ content: script });
  }
  test(`retains draft through content loading, retry and page switches at ${width} ${locale}`, async ({ page }, info) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await open(page, "inbox");
    await page.getByLabel("Retained draft").fill("Keep this draft");
    expect(await page.evaluate("window.contentRequests")).toBe(0);
    await page.getByRole("button", { name: "Knowledge", exact: true }).click();
    await expect(page.locator('[data-primary-surface="knowledge"]').getByRole("status")).toBeVisible();
    expect(await page.evaluate("window.contentRequests")).toBe(1);
    await page.evaluate("window.failContent()");
    await page.getByRole("button", { name: retry, exact: true }).click();
    await expect.poll(() => page.evaluate("window.contentRequests")).toBe(2);
    await page.evaluate("window.resolveContent()");
    await expect(page.getByText("Loaded research note")).toBeVisible();
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    await expect(page.getByLabel("Retained draft")).toHaveValue("Keep this draft");
    await page.getByRole("button", { name: "Knowledge", exact: true }).click();
    await expect(page.getByText("Loaded research note")).toBeVisible();
    expect(await page.evaluate("window.contentRequests")).toBe(2);
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath("startup-content.png") });
  });
  test(`loads direct Knowledge entry without a false empty state at ${width} ${locale}`, async ({ page }) => {
    await open(page, "knowledge");
    await expect(page.getByRole("status")).toBeVisible();
    await expect.poll(() => page.evaluate("window.contentRequests")).toBe(1);
    await expect(page.getByText("Loaded research note")).toHaveCount(0);
    await page.evaluate("window.resolveContent()");
    await expect(page.getByText("Loaded research note")).toBeVisible();
  });
}
