import { test,expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global {interface Window { finishDraft:()=>void;requests:Array<{url:string;method:string}>;}}
test.use({hasTouch:true});
let script:string;
const css=readFileSync("src/app/globals.css","utf8");
test.beforeAll(async()=>{const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";import en from "./messages/en.json";import zh from "./messages/zh-CN.json";import {UpdatesContextActions} from "./src/components/manager-workspace/UpdatesContextActions";import {DraftProgressProvider} from "./src/components/manager-workspace/DraftProgress";
const locale=location.pathname.includes("zh")?"zh-CN":"en";window.requests=[];let ready=false;let job=JSON.parse(sessionStorage.getItem("fixture-job")||"null");
window.finishDraft=()=>{ready=true;job={...job,status:"succeeded",draftId:"draft",updatedAt:new Date().toISOString()};sessionStorage.setItem("fixture-job",JSON.stringify(job));};
window.fetch=async(input,init={})=>{const url=String(input),method=init.method||"GET";window.requests.push({url,method});let payload;
if(url.endsWith("draft-jobs")&&method==="POST"){job={id:"job",eventId:"hours",messageId:"mail",status:"running",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};sessionStorage.setItem("fixture-job",JSON.stringify(job));payload={job};}
else if(url.endsWith("draft-jobs"))payload={jobs:job?[job]:[]};
else if(method==="POST")payload={action:{id:"reply",kind:"reply",state:"draft"},draft:{id:"draft",provider:"gmail",state:"draft",draftKind:"reply",subject:"TA hours",summary:"Review before replying",actionItems:[],attachments:[],receivedAt:new Date().toISOString(),suggestedReply:"[Confirm agreed hours]",toEmail:"office@example.test",toEmails:["office@example.test"],ccEmails:[],bccEmails:[],replyMode:"sender_only",updatedAt:new Date().toISOString()},sourceChanged:true,latestMessageId:"latest",message:{id:"mail",subject:"TA hours",sender:"office@example.test",recipients:[],cc:[],body:"Please agree on reduced hours."}};
else payload={status:"succeeded",actions:[{id:"reply",kind:"reply",state:ready||job?.draftId?"draft":"review",draftId:ready?"draft":undefined}]};
return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});};
function App(){const [section,setSection]=useState("updates");return <NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><DraftProgressProvider userId="fixture"><textarea aria-label="Conversation draft" defaultValue="Keep my draft"/><button onClick={()=>setSection(section==="updates"?"inbox":"updates")}>Navigate</button>{section==="updates"?<UpdatesContextActions eventId="hours"/>:<h1>Inbox</h1>}</DraftProgressProvider></NextIntlClientProvider>;}
createRoot(document.getElementById("root")).render(<App/>);
`},bundle:true,write:false,loader:{".css":"empty", ".module.css": "empty"},platform:"browser",jsx:"automatic",define:{"process.env": "{}", "process.env.NODE_ENV":'"production"',},plugins:[{name:"workspace-fixture",setup(b){b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export const useManagerWorkspace=()=>({workspace:{},updateWorkspaceState:()=>{}});',loader:"js"}));}}]});script=result.outputFiles[0].text;});
for(const width of [390,1280])for(const locale of ["en","zh"])for(const theme of ["light","dark"])test(`background drafting ${locale} ${width}px ${theme}`,async({page},info)=>{
 await page.setViewportSize({width,height:900});await page.route("https://drafts.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:`<style>${css}</style><div id="root"></div>`}));await page.goto(`https://drafts.test/${locale}`);await page.addScriptTag({content:script});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
 await page.getByRole("button",{name:locale==="en"?"Make draft":"生成草稿",exact:true}).click();
 await expect(page.getByRole("dialog")).toHaveCount(0);await expect(page.getByRole("progressbar")).toBeVisible();
 expect(await page.evaluate(()=>window.requests.filter(r=>r.method==="POST"&&r.url.endsWith("draft-jobs")).length)).toBe(1);
 await page.getByRole("button",{name:"Navigate",exact:true}).click();await expect(page.getByRole("heading",{name:"Inbox"})).toBeVisible();await expect(page.getByRole("progressbar")).toBeVisible();
 await page.screenshot({path:info.outputPath("draft-progress.png"),fullPage:false});
 await page.reload();await page.addScriptTag({content:script});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await expect(page.getByRole("progressbar")).toBeVisible();
 await page.evaluate(()=>window.finishDraft());await expect(page.getByRole("progressbar")).toHaveCount(0);await expect(page.getByRole("dialog")).toHaveCount(0);
 await page.locator(".draft-progress-panel").getByRole("button",{name:locale==="en"?"View draft":"查看草稿",exact:true}).click();await expect(page.getByRole("dialog")).toBeVisible();
 await expect(page.locator(".updates-stale-draft")).toBeVisible();await expect(page.getByRole("button",{name:locale==="en"?"Open latest email":"打开最新邮件",exact:true})).toBeVisible();
 const dialog=page.getByRole("dialog");await dialog.getByRole("button",{name:"Cc",exact:true}).click();await expect(dialog.getByRole("combobox",{name:"Cc",exact:true})).toBeVisible();await dialog.getByRole("combobox",{name:"Cc",exact:true}).fill("additional@example.test");await dialog.getByRole("combobox",{name:"Cc",exact:true}).press("Enter");await expect(dialog.getByRole("button",{name:"Remove additional@example.test",exact:true})).toBeVisible();expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await page.screenshot({path:info.outputPath("ready-draft.png"),fullPage:false});await page.keyboard.press("Escape");await expect(page.getByRole("dialog")).toHaveCount(0);await expect(page.getByRole("textbox",{name:"Conversation draft"})).toHaveValue("Keep my draft");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 expect(await page.evaluate(()=>window.requests.some(r=>r.url.includes("/send")))).toBe(false);
 await page.getByRole("button",{name:locale==="en"?"Hide progress":"隐藏进度"}).click();await expect(page.locator(".draft-progress-panel")).toHaveCount(0);
});
