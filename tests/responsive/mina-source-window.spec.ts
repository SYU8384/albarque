import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

let script: string, css: string;
test.beforeAll(async () => {
  css = readFileSync("src/app/globals.css", "utf8");
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json";
import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import {UpdateItemDetail} from "./src/components/manager-workspace/UpdateItemDetail";
import {TodayDetailWindow} from "./src/components/today/TodayDetailWindow";
import {NotificationDock,NotificationSlot} from "./src/components/primitives/NotificationDock";
import {SlideOver} from "./src/components/primitives/SlideOver";
import {FloatingManagerChat} from "./src/components/primitives/FloatingManagerChat";
import projectStyles from "./src/components/manager-workspace/projects.module.css";
import mailingStyles from "./src/components/email/mailing-lists.module.css";
import "./src/components/manager-workspace/updates-highlight.css";
const message={id:"update",role:"assistant",body:"Your ticket is for Candlelight. Would you like to add it to your calendar?",updateFinding:{id:"finding",summary:"Your ticket is for Candlelight.",significance:"",nextStep:"",urgent:false,sources:[{type:"email",id:"email-a",version:"1",title:"Candlelight ticket",body:"Candlelight at Kanze Noh Theatre, November 7, 17:30.",quotes:["Candlelight at Kanze Noh Theatre"],links:[]},{type:"email",id:"email-b",version:"1",title:"Venue details",body:"Doors open at 17:00 at the venue entrance.",quotes:["Doors open at 17:00"],links:[]}]}};
window.fetch=async(url)=>Response.json(String(url).includes("chat-runs")?{runs:[]}:{messages:[]});
const manager={assistantName:"Mina",userId:"fixture",workspace:initialWorkspace,updateWorkspaceState:()=>{}};
function App(){const [notice,setNotice]=useState(false),[open,setOpen]=useState(true),[source,setSource]=useState(true);const trigger=useRef(null);const kind=new URLSearchParams(location.search).get("kind")||"mina";
const content=<><p>Content reader</p><div style={{height:1400}}>Long content</div></>;
return <><NotificationSlot order={0}><div className="om-toast-region">{notice&&<div role="status">Saved notification</div>}</div></NotificationSlot>
{kind==="mina"&&open&&<TodayDetailWindow title="Mina" closeLabel="Close" onClose={()=>setOpen(false)}><UpdateItemDetail message={message} conversationId="feed" /></TodayDetailWindow>}
{kind==="today"&&<TodayDetailWindow title="Details" closeLabel="Close" onClose={()=>{}}><div>{content}</div></TodayDetailWindow>}
{kind==="slide"&&<SlideOver open title="Details" onClose={()=>{}}>{content}</SlideOver>}
{kind==="chat"&&<FloatingManagerChat open title="Mina" subtitle="Calendar" triggerRef={trigger} onClose={()=>{}}><div style={{overflow:"auto"}}>{content}</div></FloatingManagerChat>}
{kind==="project"&&<dialog open className={projectStyles.emailDialog} data-examples="true" data-reader={source}><header className={projectStyles.emailDialogHeader}><h2>Project emails</h2><button onClick={()=>setSource(v=>!v)}>Switch reader</button></header><div className={projectStyles.emailDialogBody}>{content}</div></dialog>}
{kind==="mailing"&&<dialog open className={mailingStyles.activityDialog}><header className={mailingStyles.activityHeader}>Mail activity</header><div className={mailingStyles.activityScroll}>{content}</div></dialog>}
{["sheet","approval","rule"].includes(kind)&&<section role="dialog" className={kind==="sheet"?"om-sheet om-proposal-sheet":kind==="approval"?"approval-detail-dialog":"om-rule-sheet"}><header>Details</header><div className="om-sheet-body">{content}</div></section>}
{kind==="review"&&<dialog open data-kind="reply" className="updates-action-dialog updates-review-dialog"><header>Review</header><div className="updates-action-body">{content}</div></dialog>}
{kind==="connected"&&<dialog open className="connected-source-dialog"><h2>Source</h2>{content}</dialog>}
{kind==="briefing"&&<aside role="dialog" className="manager-briefing-email-panel"><header>Briefing source</header><div>{content}</div></aside>}
</>}
window.toggleNotice=()=>{const event=new CustomEvent("fixture-notice");window.dispatchEvent(event)};
function NoticeControls(){const [notice,setNotice]=useState(false);React.useEffect(()=>{const toggle=()=>setNotice(v=>!v);window.addEventListener("fixture-notice",toggle);return()=>window.removeEventListener("fixture-notice",toggle)},[]);return <NotificationSlot order={30}>{notice&&<section>Background download ready</section>}</NotificationSlot>}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en}><ManagerWorkspaceContext.Provider value={manager}><NotificationDock><App/><NoticeControls/></NotificationDock></ManagerWorkspaceContext.Provider></NextIntlClientProvider>);
` }, bundle: true, write: false, outdir: "out", platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "fixture", setup(b) {
    b.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "manager", namespace: "fixture" }));
    b.onResolve({ filter: /InboxRouteSurface$/ }, () => ({ path: "email", namespace: "fixture" }));
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "dynamic", namespace: "fixture" }));
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: "link", namespace: "fixture" }));
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
    b.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ loader: "tsx", resolveDir: process.cwd(), contents:
      path === "manager" ? `import React from "react";export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;` :
      path === "email" ? `import React,{useState,useEffect} from "react";export function InboxRouteSurface({readerMessageId}){const [tab,setTab]=useState("Timeline");useEffect(()=>{window.readerMounts=(window.readerMounts||0)+1},[]);return <div><h3>Original {readerMessageId}</h3><button onClick={()=>setTab(v=>v==="Timeline"?"Graph":"Timeline")}>Switch view</button><p>Selected view: {tab}</p>{Array.from({length:45},(_,i)=><p key={i}>Ticket detail {i}: Candlelight at 観世能楽堂, November 7, 17:30.</p>)}</div>}` :
      path === "link" ? `export default function Link({children,...props}){return <a {...props}>{children}</a>}` :
      path === "navigation" ? `export const useRouter=()=>({push:()=>{},replace:()=>{}});export const usePathname=()=>"/updates";export const useSearchParams=()=>new URLSearchParams();` :
      `import React from "react";export default function dynamic(load,options){const Lazy=React.lazy(()=>new Promise(resolve=>{window.releaseSource=()=>load().then(Component=>resolve({default:Component}));}));return props=><React.Suspense fallback={options?.loading?React.createElement(options.loading):null}><Lazy {...props}/></React.Suspense>}`
    }));
  } }] });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});

async function mount(page: import("@playwright/test").Page, kind = "mina") {
  await page.route("https://source.fixture/**", route => route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div>` }));
  await page.goto("https://source.fixture/?kind=" + kind);
  await page.addScriptTag({ content: script });
}

for (const viewport of [{ width: 1280, height: 960 }, { width: 1100, height: 720 }, { width: 390, height: 844 }]) {
  test(`source loading, pinned navigation and independent reading state ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await mount(page);
    const dialog = page.getByRole("dialog", { name: "Mina", exact: true });
    const originalBox = await dialog.boundingBox();
    const input = dialog.getByRole("textbox");
    await input.fill("Keep my draft");
    await dialog.getByRole("button", { name: "Candlelight ticket", exact: true }).click();
    await expect(dialog.getByRole("status")).toHaveText("Loading source email…");
    expect(await dialog.boundingBox()).toEqual(originalBox);
    await page.evaluate(() => (window as any).releaseSource());
    await expect(dialog.getByText("Original email-a")).toBeVisible();
    await dialog.getByRole("button", { name: "Switch view" }).click();
    const reader = dialog.locator(".om-update-source-reader:not([hidden])");
    await reader.hover();
    await page.mouse.wheel(0, 750);
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    const position = await reader.evaluate(el => el.scrollTop);
    const back = dialog.getByRole("button", { name: "Back to Mina" });
    await expect(back).toBeInViewport();
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
    expect(await dialog.evaluate(el => el.scrollTop)).toBe(0);
    await back.click();
    await expect(input).toHaveValue("Keep my draft");
    await dialog.getByRole("button", { name: "Venue details" }).click();
    await expect(dialog.getByText("Selected view: Timeline", { exact: true })).toBeVisible();
    await back.click();
    await dialog.getByRole("button", { name: "Candlelight ticket", exact: true }).click();
    await expect(dialog.getByText("Selected view: Graph", { exact: true })).toBeVisible();
    expect(await reader.evaluate(el => el.scrollTop)).toBe(position);
    expect(await page.evaluate(() => (window as any).readerMounts)).toBe(2);
    expect(await dialog.boundingBox()).toEqual(originalBox);
    await expect(page.locator(".om-notification-summary:visible")).toHaveCount(0);
    await page.evaluate(() => (window as any).toggleNotice());
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(page.getByText("Background download ready")).toBeVisible();
    await page.evaluate(() => (window as any).toggleNotice());
    await expect(page.locator(".om-notification-summary:visible")).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
    await test.info().attach("source-reader", { body: await page.screenshot({ path: `artifacts/previews/mina-source-${viewport.width}.png` }), contentType: "image/png" });
  });

  test(`content windows share dimensions ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    for (const kind of ["today", "slide", "chat", "project", "mailing", "sheet", "approval", "rule", "review", "connected", "briefing"]) {
      await mount(page, kind);
      const dialog = page.getByRole("dialog").first();
      await expect(dialog).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.width, kind).toBeCloseTo(Math.min(760, viewport.width - 24), 0);
      expect(box.height, kind).toBeCloseTo(Math.min(820, viewport.height - 36), 0);
      expect(box.x, kind).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, kind).toBeLessThanOrEqual(viewport.height);
      if (kind === "project") {
        await page.getByRole("button", { name: "Switch reader" }).click();
        expect(await dialog.boundingBox()).toEqual(box);
      }
    }
  });
}
