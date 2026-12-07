import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json";
import {PrimarySurfaceHost} from "./src/components/manager-workspace/PrimarySurfaceHost";
import {EmailSourcePreviewSheet} from "./src/components/manager-workspace/EmailSourcePreviewSheet";
import {navigateClient} from "./src/lib/client-navigation";
const locale = location.search.includes("zh") ? "zh-CN" : "en";
window.pendingSources = {};
window.fetch = (url) => new Promise(resolve => { window.pendingSources[String(url).split("/").pop()] = value => resolve(new Response(JSON.stringify({message:value}), {headers:{"Content-Type":"application/json"}})); });
window.openSource = () => {}; window.selectSource = () => {};
function Fixture(){const [source,setSource]=React.useState(null); window.openSource=()=>setSource("old");window.selectSource=setSource;return <NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}>
<nav><button onClick={()=>navigateClient("/manager")}>Manager</button><button onClick={()=>navigateClient("/inbox")}>Inbox</button><button onClick={()=>navigateClient("/work")}>Work</button></nav>
<PrimarySurfaceHost><p>Server route</p></PrimarySurfaceHost>
{source?<EmailSourcePreviewSheet emailId={source} onBack={()=>setSource(null)} closeLabel="Close"/>:null}
</NextIntlClientProvider>};createRoot(document.getElementById("root")).render(<Fixture/>);
` }, bundle:true, write:false, platform:"browser", jsx:"automatic", loader:{".css":"empty", ".module.css": "empty"}, define:{"process.env":"{}","process.env.NODE_ENV":'"production"',},
    plugins:[{ name:"loading-fixture", setup(b) {
      b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
      b.onResolve({filter:/^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
      b.onResolve({filter:/\/today\/GlobalTodaySurface$/},()=>({path:"surfaces",namespace:"fixture"}));
      b.onResolve({filter:/^(\.\/ChatRouteSurface|\.\/InboxRouteSurface|\.\/LegacyReviewRedirect|\.\/route-surfaces)$/},()=>({path:"surfaces",namespace:"fixture"}));
      b.onResolve({filter:/^@\/components\/email\/EmailConversationReader$/},()=>({path:"reader",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({loader:"jsx",resolveDir:process.cwd(),contents:path==="navigation"?'export const usePathname=()=>"/manager";export const useSearchParams=()=>new URLSearchParams();':path==="dynamic"?`import React from "react";export default function dynamic(load,options){const Lazy=React.lazy(()=>new Promise(resolve=>setTimeout(()=>resolve(load().then(defaultExport=>({default:defaultExport}))),220)));return props=><React.Suspense fallback={React.createElement(options.loading)}><Lazy {...props}/></React.Suspense>;}`:path==="reader"?'import React from "react";export const EmailConversationReader=({items})=><p>{items[0]?.bodyText}</p>;':`import React from "react";export const GlobalTodaySurface=()=> <h1>Today content</h1>;export const ChatRouteSurface=()=> <section><h1>Updates</h1><textarea aria-label="Manager draft"/></section>;export const InboxRouteSurface=()=> <h1>Inbox content</h1>;export const WorkRouteSurface=()=> <h1>Work content</h1>;export const KnowledgeRouteSurface=()=> <h1>Knowledge</h1>;export const RelationshipsRouteSurface=()=> <h1>Relationships</h1>;export const GoalsSurface=()=> <h1>Goals</h1>;export const CalendarSurface=()=> <h1>Calendar</h1>;export const WorkCompatibilitySurface=()=> <h1>Work</h1>;export const LegacyReviewRedirect=()=> <h1>Review</h1>;` }));
    }}]
  });
  script=result.outputFiles[0].text;
});
for (const width of [390,1280]) for (const locale of ["en","zh-CN"]) test(`loading feedback and stale-source safety ${locale} ${width}`, async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",e=>{ errors.push(e.message); console.log(e.stack); });
  await page.setViewportSize({width,height:844});
  await page.route("https://loading.test/**",r=>r.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
  await page.goto(`https://loading.test/manager?locale=${locale}`);await page.addScriptTag({content:script});
  const loading=locale==="en"?"Loading…":"正在加载…";
  await expect(page.getByRole("status")).toHaveText(loading);
  await expect(page.getByRole("heading",{name:"Updates"})).toBeVisible();
  await page.getByRole("textbox",{name:"Manager draft"}).fill("Preserve this draft");
  await page.getByRole("button",{name:"Inbox",exact:true}).click();
  await expect(page.getByRole("status")).toHaveText(loading);
  await expect(page.getByRole("heading",{name:"Updates"})).not.toBeVisible();
  await expect(page.getByRole("heading",{name:"Inbox content"})).toBeVisible();
  await page.getByRole("button",{name:"Manager",exact:true}).click();
  await expect(page.getByRole("textbox",{name:"Manager draft"})).toHaveValue("Preserve this draft");
  const timings = await page.evaluate(async () => {
    const samples: number[] = [];
    const buttons = document.querySelectorAll<HTMLButtonElement>("nav button");
    for (let run = 0; run < 10; run++) {
      const start = performance.now(); buttons[1].click();
      await new Promise(requestAnimationFrame);
      const inbox = document.querySelector<HTMLElement>('[data-primary-surface="inbox"]');
      if (!inbox || inbox.hidden) throw new Error("Destination did not become visible on the next frame");
      samples.push(performance.now() - start);
      buttons[0].click(); await new Promise(requestAnimationFrame);
    }
    return samples;
  });
  await info.attach("warm-navigation-ms", { body: JSON.stringify(timings), contentType: "application/json" });
  const median = [...timings].sort((a,b)=>a-b)[Math.floor(timings.length/2)];
  expect(median).toBeLessThan(100);
  await page.evaluate(()=>{const w=window as any;w.openSource();});
  await page.waitForFunction(()=>Boolean((window as any).pendingSources.old));
  await page.evaluate(()=>{(window as any).selectSource("new");});
  await page.waitForFunction(()=>Boolean((window as any).pendingSources.new));
  await page.evaluate(()=>{(window as any).pendingSources.old({id:"old",subject:"Old email",sender:"Old sender",bodyText:"Stale body"});});
  await expect(page.getByRole("dialog")).not.toContainText("Stale body");
  await expect(page.getByRole("dialog")).not.toContainText("Old email");
  await page.evaluate(()=>{(window as any).pendingSources.new({id:"new",subject:"Current email",sender:"Current sender",bodyText:"Current body"});});
  await expect(page.getByRole("dialog")).toContainText("Current body");
  await page.keyboard.press("Escape");await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.screenshot({path:info.outputPath("loaded-manager.png")});
});
