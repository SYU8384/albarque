import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {ApprovalInbox} from "./src/components/manager-workspace/ApprovalInbox";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale = document.documentElement.lang;
const item = {id:'p1',kind:'proposal',title:'Review CI failure',reason:'A CI job failed',status:'pending',created_at:'2026-10-17T00:00:00Z',updated_at:'2026-10-17T00:00:00Z',queue_updated_at:null,item_type:'create_task',source_label:'GitHub',group_key:'ci',due_at:null,priority:'normal',view:'suggested'};
const proposal={id:'p1',title:item.title,summary:'Check CI',reason:item.reason,status:'pending',updatedAt:item.updated_at,source:{type:'email',messageId:'email-1'},mutations:[{id:'m1',kind:'create_task',task:{title:item.title}}],selectedMutationIds:['m1'],dependencies:[],knowledgeSuggestions:[],canApproveSelected:true};
if(document.documentElement.dataset.review==='long') {
  proposal.reason='Evidence for this review. '.repeat(100);
  proposal.mutations=Array.from({length:20},(_,i)=>({id:'m'+i,kind:'create_task',task:{title:'Review CI failure '+i}}));
  proposal.selectedMutationIds=proposal.mutations.map(m=>m.id);
}
let details=0, lists=0;
window.requests=[];
window.fetch=async(url,init)=>{
  window.requests.push({url:String(url),method:init?.method});
  if(init?.method==='PATCH') {await new Promise(resolve=>window.save=resolve);return new Response(JSON.stringify({proposal:{...proposal,status:'rejected'}}));}
  if(String(url).includes('/api/approvals/proposal/')) {if(++details>1)await new Promise(resolve=>window.preflight=resolve);return new Response(JSON.stringify({item,proposal}));}
  if(++lists>1)await new Promise(resolve=>window.refresh=resolve);
  return new Response(JSON.stringify({items:[item],total:1,counts:{suggested:1,attention:1,suggestions:1,later:0,history:0},nextCursor:null}));
};
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='en'?en:zh}><ApprovalInbox destination='work' followLinks={false}/></NextIntlClientProvider>);
`},
    loader: {".css": "empty", ".module.css": "empty"}, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: {"process.env.NODE_ENV": '"production"', "process.env": "{}"},
    plugins: [{name:"fixtures",setup(b) {
      b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
      b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:args.path==='navigation'
        ? 'export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/work";'
        : "export const useManagerWorkspace=()=>({userId:'dismiss-fixture',workspace:{proposalBatches:[]},updateWorkspaceState:()=>{}});export const useOptionalManagerWorkspace=useManagerWorkspace;"}));
    }}],
  });
  script = result.outputFiles[0].text;
});
for (const locale of ["en", "zh-CN"]) for (const width of [390,1280]) {
  test(`dismiss feedback and nonblocking save ${locale} ${width}`,async({page},info)=>{
    const errors: string[]=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.setViewportSize({width,height:900});
    await page.setContent(`<html lang="${locale}"><style>${css}</style><div id="root"></div></html>`);
    await page.addScriptTag({content:script});
    await page.getByRole("button",{name:/Review CI failure/}).click();
    const button=page.getByRole("button",{name:locale==='en'?"Dismiss and prevent repeats":"忽略并阻止重复建议"});
    await expect(button).toBeVisible();
    await button.click({trial:true});
    const box=await button.boundingBox();
    if (width===390) expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x+box!.width).toBeLessThanOrEqual(width);
    const layout = await page.locator(".om-proposal-sheet").evaluate(sheet => {
      const body = sheet.querySelector(".om-proposal-sheet-body")!;
      const evidence = sheet.querySelector(".om-proposal-evidence")!;
      const section = sheet.querySelector(".om-proposal-sheet-section")!;
      const reminder = sheet.querySelector(".approval-bulk")!;
      const rect = (element: Element) => element.getBoundingClientRect();
      return {height:rect(sheet).height,footerBottom:rect(sheet.querySelector("footer")!).bottom,evidenceHeight:rect(evidence).height,
        reminderHeight:rect(reminder).height,gap:rect(section).top-rect(evidence).bottom,
        alignContent:getComputedStyle(body).alignContent};
    });
    expect(layout.evidenceHeight).toBeLessThan(130);
    expect(layout.reminderHeight).toBeLessThan(60);
    expect(layout.gap).toBeLessThanOrEqual(18);
    expect(layout.height).toBe(Math.min(820,900-36));
    expect(layout.footerBottom).toBe(18+layout.height);
    await page.screenshot({path:info.outputPath("label.png")});
    await button.focus();
    await page.keyboard.press("Enter");
    const pending=page.getByRole("button",{name:locale==='en'?"Dismissing…":"正在忽略…"});
    await expect(pending).toBeDisabled();
    await expect(page.getByRole("status")).toHaveText(locale==='en'?"Dismissing…":"正在忽略…");
    await page.evaluate(()=> (window as any).preflight());
    await expect.poll(()=>page.evaluate(()=>(window as any).requests.filter((r:any)=>r.method==='PATCH').length)).toBe(1);
    await page.evaluate(()=> (window as any).save());
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button",{name:/Review CI failure/})).toHaveCount(0);
    const requests=await page.evaluate(()=>(window as any).requests);
    expect(requests.filter((r:any)=>r.url.startsWith('/api/review?resource=queue&'))).toHaveLength(2);
    expect(requests.some((r:any)=>r.url.includes('/api/workspace'))).toBe(false);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
  });
}
for (const width of [390,1280]) test(`long review keeps footer visible and scrolls evidence at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height:700});
  await page.setContent(`<html lang="en" data-review="long"><style>${css}</style><div id="root"></div></html>`);
  await page.addScriptTag({content:script});
  const row=page.getByRole("button",{name:/Review CI failure/});
  await row.click();
  const dismiss=page.getByRole("button",{name:"Dismiss and prevent repeats"});
  await dismiss.click({trial:true});
  await expect(page.getByRole("combobox",{name:"Remind me"})).toHaveCount(0);
  await expect(page.getByLabel("Reminder date and time")).toHaveCount(0);
  const layout=await page.locator(".om-proposal-review-sheet").evaluate(sheet=>{
    const body=sheet.querySelector(".om-proposal-sheet-body")!;
    const footer=sheet.querySelector("footer")!.getBoundingClientRect();
    return {height:sheet.getBoundingClientRect().height,scrollHeight:body.scrollHeight,clientHeight:body.clientHeight,footerBottom:footer.bottom,footerTop:footer.top};
  });
  expect(layout.height).toBeLessThanOrEqual(700);
  expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);
  expect(layout.footerBottom).toBeLessThanOrEqual(700);
  expect(layout.footerTop).toBeGreaterThan(400);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.locator(".om-proposal-sheet-body").evaluate(body=>{body.scrollTop=body.scrollHeight;});
  await expect(page.getByText("Review CI failure 19",{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath("long-review.png")});
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toBeFocused();
});