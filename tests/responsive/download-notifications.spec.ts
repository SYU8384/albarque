import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
let css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader:"tsx", contents:`
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json";
import ja from "./messages/ja.json";
import zh from "./messages/zh-CN.json";
import {ToastProvider,useToast} from "./src/components/primitives/Toast";
import {DownloadProvider,useDownload} from "./src/components/downloads/DownloadProvider";
import {DraftProgressProvider} from "./src/components/manager-workspace/DraftProgress";
import {EmailSendSafetyProvider} from "./src/components/email/EmailSendSafetyProvider";
import {FloatingManagerChat} from "./src/components/primitives/FloatingManagerChat";
const filename="01_雇用申請書様式（＋記入例）_リサーチアシスタント_記入用_2026.xlsx"; let finish;window.finishSave=()=>finish();
window.showSaveFilePicker=async()=>({createWritable:async()=>({write:async()=>{},abort:async()=>{},close:()=>new Promise(resolve=>{finish=resolve})}),getFile:async()=>new File([new Uint8Array(4096)],filename,{type:"application/octet-stream"})});
window.fetch=async(input,init)=>{
 const url=String(input);
 if(url==="/api/file")return new Response(new Uint8Array(4096),{headers:{"Content-Length":"4096"}});
 if(url==="/api/email/send-queue")return Response.json({enabled:true,sends:[{id:"s",subject:"Meeting confirmation",state:"pending",sendAt:new Date(Date.now()+60000).toISOString(),undoUntil:new Date(Date.now()+60000).toISOString()}]});
 if(url.endsWith("/draft-jobs"))return Response.json({jobs:[{id:"j",messageId:"m",eventId:"e",subject:"Reply to Maya",status:"succeeded",draftId:"draft",updatedAt:new Date().toISOString()}]});
 return Response.json({});
};
function Controls(){const start=useDownload(),{toast}=useToast();const [dialog,setDialog]=useState(false),[chat,setChat]=useState(false);const ref=React.useRef(null);return <><button onClick={()=>start("/api/file",filename)}>Download file</button><button onClick={()=>toast({body:"Settings saved",durationMs:0})}>Notify</button><button onClick={()=>setDialog(true)}>Open dialog</button><button ref={ref} onClick={()=>setChat(!chat)}>Chat</button><FloatingManagerChat open={chat} title="Manager" subtitle="Project chat" triggerRef={ref} onClose={()=>setChat(false)}><textarea aria-label="Message"/></FloatingManagerChat>{dialog?<dialog ref={el=>{if(el&&!el.open)el.showModal()}} role="dialog" aria-modal="true"><button onClick={()=>setDialog(false)}>Close dialog</button></dialog>:null}</>}
const locale=new URLSearchParams(location.search).get("locale")||"en";
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><ToastProvider><DownloadProvider userId="fixture"><DraftProgressProvider userId="fixture"><EmailSendSafetyProvider userId="fixture"><Controls/></EmailSendSafetyProvider></DraftProgressProvider></DownloadProvider></ToastProvider></NextIntlClientProvider>);
`}, outdir:"out", bundle:true, write:false, plugins:[{name:"draft-window",setup(b){b.onResolve({filter:/^\.\/UpdatesContextActions$/},()=>({path:"window",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const UpdatesDraftWindow=()=>null;",loader:"js"}));}}], platform:"browser", format:"iife", jsx:"automatic", define:{"process.env.NODE_ENV":'"production"'} });
  script=result.outputFiles.find(f=>f.path.endsWith(".js"))!.text; css += result.outputFiles.find(f=>f.path.endsWith(".css"))?.text ?? "";
});
for(const theme of ["light","dark"])for(const width of [390,1280])for(const locale of ["en","ja","zh-CN"])test(`consistent notifications ${width}px ${locale} ${theme}`,async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width,height:900});
  await page.route("https://downloads.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><style>body{margin:0}#root{padding:16px}dialog{background:var(--panel);color:var(--ink)}</style><main id="root"></main>`}));
  await page.goto("https://downloads.fixture/?locale="+locale);await page.addScriptTag({content:script});
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
  await page.getByText("Download file",{exact:true}).click();await page.getByText("Notify",{exact:true}).click();
  await expect(page.locator(".om-download-track")).toHaveAttribute("aria-valuenow","99");
  const cards=page.locator(".om-notification-dock .om-notice,.om-notification-dock .draft-progress-panel,.om-notification-dock .om-email-send-queue");
  await expect(cards).toHaveCount(4);
  const geometry=await cards.evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return{x:r.x,y:r.y,width:r.width,bottom:r.bottom,radius:s.borderRadius,background:s.backgroundColor}}));
  expect(new Set(geometry.map(g=>g.width))).toHaveProperty("size",1);expect(new Set(geometry.map(g=>g.radius))).toHaveProperty("size",1);
  await page.screenshot({path:info.outputPath("stack-before.png"),fullPage:true});
  const ordered=[...geometry].sort((a,b)=>a.y-b.y);
  for(let i=1;i<ordered.length;i++)expect(ordered[i].y-ordered[i-1].bottom, JSON.stringify(geometry)).toBeGreaterThanOrEqual(7);
  expect(ordered[0].y).toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  // The card is still saving, so the dialog layout checks never race the completed fade.
  await page.getByText("Open dialog",{exact:true}).click();
  await expect(page.locator("dialog .om-notification-dock .om-email-send-queue")).toBeVisible();
  await page.locator("dialog").evaluate(el=>Object.assign(el.style,{height:"calc(100dvh - 32px)",width:"calc(100vw - 32px)",margin:"16px",inset:"0"}));
  await expect(page.locator(".om-notification-summary")).toBeVisible();
  await expect(page.locator("dialog .om-email-send-queue")).toBeVisible();
  await expect(page.locator("dialog .om-download")).toBeInViewport();
  await expect(page.locator("dialog .om-toast")).toBeHidden();
  await page.locator(".om-notification-summary").click();
  await expect(page.locator("dialog .om-toast")).toBeVisible();
  await page.locator(".om-notification-summary").click();
  await page.getByText("Close dialog",{exact:true}).click();
  await page.getByText("Chat",{exact:true}).click();
  await expect.poll(async()=>{const c=await page.locator("[data-floating-manager-chat]").boundingBox(),d=await page.locator(".om-notification-dock").boundingBox();return d!.x+d!.width<=c!.x || d!.y+d!.height<=c!.y;}).toBe(true);
  const card=page.locator(".om-download");
  const clear=page.locator(".om-download-controls button").last();
  await expect(clear).toBeHidden();
  const before=(await card.boundingBox())!;
  await page.evaluate(()=> (window as any).finishSave());
  await expect(page.locator(".om-download-track")).toHaveCount(0);
  await expect(card.locator(".om-notice-title")).toHaveText("01_雇用申請書様式（＋記入例）_リサーチアシスタント_記入用_2026.xlsx");
  await expect(card.locator(".om-download-numbers")).toHaveText("4 KB");
  await expect(clear).toBeVisible();
  const after=(await card.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.y+after.height).toBeCloseTo(before.y+before.height, 0);
  await page.screenshot({path:info.outputPath("download-notifications.png"),fullPage:true});
  await expect(page.locator(".om-download")).toHaveCount(0,{timeout:8000});
  expect(errors).toEqual([]);
});

test("keeps a completed Windows download available while using its keyboard controls", async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route("https://downloads.fixture/**", route => route.fulfill({
    contentType: "text/html",
    body: '<style>'+css+'</style><main id="root"></main>',
  }));
  await page.goto("https://downloads.fixture");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "userAgent", { value: "AlbarqueDownloads/1" });
    const bridge = new EventTarget();
    const messages: unknown[] = [];
    Object.defineProperty(bridge, "postMessage", { value: (message: unknown) => messages.push(message) });
    Object.assign(window, { chrome: { webview: bridge }, sentDownloadMessages: messages });
  });
  await page.addScriptTag({ content: script });
  await expect.poll(() => page.evaluate(() => (window as any).sentDownloadMessages)).toContainEqual({
    type: "downloads:session", ownerId: "fixture",
  });
  const send = (state: string) => page.evaluate(state => {
    (window as any).chrome.webview.dispatchEvent(new MessageEvent("message", {
      data: { type: "download", ownerId: "fixture", item: { id: "w1", filename: "Budget.xlsx", state, received: 4096 } },
    }));
  }, state);
  const card = page.locator(".om-download");
  await send("downloading");
  await expect(card.getByRole("progressbar")).toBeVisible();
  const before = (await card.boundingBox())!;
  await send("completed");
  const filename = card.getByRole("button", { name: "Budget.xlsx" });
  await expect(filename).toBeVisible();
  const after = (await card.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.y + after.height).toBeCloseTo(before.y + before.height, 0);
  await page.getByRole("button", { name: "Clear completed" }).focus();
  await page.keyboard.press("Tab");
  await expect(filename).toBeFocused();
  await page.clock.runFor(5000);
  await expect(filename).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).sentDownloadMessages)).toContainEqual({
    type: "downloads:open", id: "w1",
  });
  await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Show in folder" })).toBeFocused();
  await page.clock.runFor(5000);
  const dismiss = card.getByRole("button", { name: "Dismiss download" });
  await page.keyboard.press("Tab");
  await expect(dismiss).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dismiss).not.toBeFocused();
  await page.clock.runFor(4000);
  await expect(card).toHaveCount(0);
});
