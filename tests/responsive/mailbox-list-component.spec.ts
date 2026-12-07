import { fromPickerCss, fromPickerPlugin } from "./from-picker-fixture";
import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const moduleCss = readFileSync("src/components/manager-workspace/inbox/mailbox-panel.module.css", "utf8");
let css = readFileSync("src/app/globals.css", "utf8") + moduleCss;
css += fromPickerCss;
const classes = Object.fromEntries([...moduleCss.matchAll(/\.([A-Za-z][\w-]*)/g)].map(match => [match[1], match[1]]));
test.use({ timezoneId: "Asia/Tokyo" });
let script: string, baseline: string;
async function bundle(original = false) {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useState} from "react";import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {StandaloneMailboxPanel} from "./src/components/manager-workspace/inbox/mailbox-panel";
const row=(id,subject)=>({id,provider:"gmail",fromEmail:"me@example.com",toEmail:"research.account.with.a.very.long.address@example.com",toEmails:["research.account.with.a.very.long.address@example.com"],subject,suggestedReply:"Full message body",summary:"",actionItems:[],attachments:[],state:"draft",createdAt:"2026-10-01T01:00:00Z",updatedAt:"2026-10-20T01:00:00Z",receivedAt:"2025-01-01T00:00:00Z"});
let drafts=[row("one","2027年度都市経済学術院助手面接審査について / 2027 Research Associate position at the Faculty of Urban Studies and Economics, Hollin University"),row("two","Re: エリート研究について"),row("three","Seminar tomorrow!")];
window.mailboxRequests=0;window.deleteCalls=0;window.failDelete=false;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
window.fetch=async(url,init)=>{
 const path=String(url);
 if(path.includes("?mailbox=")){window.mailboxRequests++;const sent=path.endsWith("sent");const snapshot=sent?[{...row("sent","Sent message subject"),state:"delivered",sentAt:"2026-10-03T02:30:00Z"}]:[...drafts];await wait(450);return Response.json({drafts:snapshot},{headers:{"Server-Timing":"mailbox;dur=450"}});}
 if(init?.method==="DELETE"){window.deleteCalls++;await wait(700);if(window.failDelete)return Response.json({error:"Deletion refused"},{status:409});drafts=drafts.filter(item=>!path.endsWith(item.id));return Response.json({ok:true});}
 return Response.json({signature:{},recipients:[]});
};
function App(){const[open,setOpen]=useState(true);return <NextIntlClientProvider locale={window.fixtureLocale} messages={{}}><button onClick={()=>setOpen(true)}>Open mailbox</button>{open?<StandaloneMailboxPanel initialMode="drafts" onClose={()=>setOpen(false)} onDraftSaved={()=>setOpen(false)}/>:null}</NextIntlClientProvider>};
createRoot(document.getElementById("root")).render(<App/>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [fromPickerPlugin, { name: "fixture", setup(b) {
 b.onLoad({filter:/mailbox-panel\.module\.css$/},()=>({contents:`export default ${JSON.stringify(classes)}`,loader:"js"}));
 b.onLoad({filter:/ManagerWorkspaceProvider\.tsx$/},()=>({contents:'export const useManagerWorkspace=()=>({userId:"mailbox-fixture",workspace:{emailDraftingPreferences:{}}});',loader:"js"}));
 b.onLoad({filter:/use-mail-accounts\.ts$/},()=>({contents:'export const useMailAccounts=()=>({enabled:false,accounts:[],refresh:async()=>{}});',loader:"js"}));
 b.onLoad({filter:/ApprovalInbox\.tsx$/},()=>({contents:'export const ApprovalInbox=()=>null;',loader:"js"}));
 if(original)b.onLoad({filter:/inbox\/mailbox-panel\.tsx$/},()=>({contents:execFileSync("git",["show","b66b106:src/components/manager-workspace/inbox/mailbox-panel.tsx"],{encoding:"utf8"}),loader:"tsx"}));
 }}] }); return result.outputFiles[0].text;
}
test.beforeAll(async () => { script = await bundle(); baseline = await bundle(true); });
async function open(page: Page, source: string, locale = "en", scheme = "light") {
 await page.route("https://mailbox-list.test/", route => route.fulfill({contentType:"text/html",body:`<html data-theme="${scheme}"><style>${css}</style><div id="root"></div></html>`}));
 await page.goto("https://mailbox-list.test/");
 await page.evaluate(({locale,scheme})=>{Object.assign(window,{fixtureLocale:locale});document.documentElement.dataset.colorScheme=scheme;document.documentElement.style.colorScheme=scheme;}, {locale,scheme});
 await page.addScriptTag({content:source});
}
for (const locale of ["en", "zh-CN"]) for (const scheme of ["light", "dark"]) for (const width of [390, 1280]) {
 test(`compact mailbox ${locale} ${scheme} ${width}px`, async ({page}, info) => {
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:scheme as "light"|"dark"});
  await open(page,script,locale,scheme);
  const rows=page.locator("[data-mailbox-row]");await expect(rows).toHaveCount(3);
  expect((await rows.first().boundingBox())!.y).toBeLessThan(240);
  const sizes=await rows.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height));expect(sizes).toEqual([64,64,64]);
  await expect(rows.first().locator("time")).toHaveAttribute("datetime","2026-10-01T01:00:00Z");
  await expect(rows.first().locator("time")).toHaveAttribute("title", /10:00/);
  const trash=rows.first().locator("button").last();expect((await trash.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await rows.first().locator("button").first().focus();await expect(rows.first().getByRole("tooltip")).toBeVisible();
  expect((await rows.first().getByRole("tooltip").boundingBox())!.width).toBeGreaterThan(160);
  await expect(rows.first().locator("strong")).toHaveCSS("text-overflow","ellipsis");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("drafts.png"),fullPage:true});
  const refresh=page.getByRole("button",{name:locale==="en"?"Refresh mail status":"刷新邮件状态",exact:true});
  await expect(refresh).toHaveAttribute("title",locale==="en"?"Refresh mail status":"刷新邮件状态");
  const beforeRefresh=await page.evaluate(()=>(window as typeof window & {mailboxRequests:number}).mailboxRequests);await refresh.click();await expect.poll(()=>page.evaluate(()=>(window as typeof window & {mailboxRequests:number}).mailboxRequests)).toBeGreaterThan(beforeRefresh);
  await trash.focus();await page.keyboard.press("Enter");await expect(rows).toHaveCount(2);
  await expect(rows.first().locator("button").first()).toBeFocused();
  await expect(page.getByRole("heading",{name:"Drafts",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Sent",exact:true}).click();await expect(rows).toHaveCount(1);
  await expect(rows.first().locator("time")).toHaveAttribute("datetime","2026-10-03T02:30:00Z");
  await page.screenshot({path:info.outputPath("sent-list.png"),fullPage:true});
  await rows.first().locator("button").click();await expect(page.getByRole("heading",{name:"Sent message",exact:true})).toBeVisible();
  await expect(page.locator(".om-sent-message-summary time")).toHaveAttribute("datetime","2026-10-03T02:30:00Z");
  await page.screenshot({path:info.outputPath("sent.png"),fullPage:true});expect(errors).toEqual([]);
 });
}
test("failed delete rolls back without opening compose",async({page})=>{
 await open(page,script);await expect(page.locator("[data-mailbox-row]")).toHaveCount(3);
 await page.evaluate(()=>{Object.assign(window,{failDelete:true});});
 await page.getByRole("button",{name:/Delete draft.*2027/}).click();await expect(page.locator("[data-mailbox-row]")).toHaveCount(2);
 await expect(page.getByText("Deletion refused")).toBeVisible();await expect(page.locator("[data-mailbox-row]")).toHaveCount(3);
 await expect(page.getByRole("heading",{name:"Drafts",exact:true})).toBeVisible();
});
test("compares baseline and new cold, reopen, tab and delete timings with delayed API responses",async({page},info)=>{
 const results:Record<string,unknown>={};
 for(const [name,source] of [["baseline",baseline],["updated",script]]){
  await open(page,source);
  const cold=await page.evaluate(async()=>{const start=performance.now();while(!document.querySelector('[aria-label^="Delete draft"]'))await new Promise(requestAnimationFrame);return performance.now()-start;});
  await page.getByRole("button",{name:"Close mail"}).click();
  const reopen=await page.evaluate(async()=>{const start=performance.now();(Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Open mailbox") as HTMLButtonElement).click();while(!document.querySelector('[aria-label^="Delete draft"]'))await new Promise(requestAnimationFrame);return performance.now()-start;});
  await page.getByRole("button",{name:"Sent",exact:true}).click();await expect(page.getByText("Sent message subject")).toBeVisible();
  const tab=await page.evaluate(async()=>{const start=performance.now();(Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Drafts") as HTMLButtonElement).click();while(!document.querySelector('[aria-label^="Delete draft"]'))await new Promise(requestAnimationFrame);return performance.now()-start;});
  // Wait for a baseline background refresh before measuring delete.
  await page.waitForTimeout(500);
  const deletion=await page.evaluate(async()=>{const btn=document.querySelector<HTMLButtonElement>('[aria-label^="Delete draft"]')!;const label=btn.getAttribute("aria-label");const start=performance.now();btn.click();while(Array.from(document.querySelectorAll("button")).some(b=>b.getAttribute("aria-label")===label))await new Promise(requestAnimationFrame);return performance.now()-start;});
  results[name]={coldMs:cold,reopenMs:reopen,warmTabMs:tab,deleteFeedbackMs:deletion};
  if(name==="updated"){expect(reopen).toBeLessThan(100);expect(tab).toBeLessThan(100);expect(deletion).toBeLessThan(100);}
 }
 console.log(JSON.stringify(results));await info.attach("timings.json",{body:JSON.stringify(results,null,2),contentType:"application/json"});
});
