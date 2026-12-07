import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {InboxRouteSurface} from "./src/components/manager-workspace/InboxRouteSurface";
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import {ToastProvider} from "./src/components/primitives/Toast";import {initialWorkspace} from "./src/lib/sample-workspace";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const labels=[{id:"label",slug:"clients",name:"Clients",kind:"custom",status:"active",isPinned:true,isHidden:false,showInUnfilteredInbox:true}];
const base={provider:"gmail",accountId:"11111111-1111-4111-8111-111111111111",accountEmail:"work@example.com",fromEmail:"client@example.com",sender:"Client",recipients:["work@example.com"],preview:"Please review the contract.",cardPreview:"Please review the contract.",cardContentFlags:[],verificationMatched:false,attachments:[],receivedAt:"2026-11-01T01:00:00Z",replyState:"none",workState:"none",recommendedAction:"reply",urgencyReasons:[],managerSentence:"",linkedRecordCount:0};
const triage={priority:"medium",disposition:"inbox",flags:[],reason:"Contract requires attention",summary:"Review contract",suggestedAction:"Reply",labels,suggestedLabels:[],dismissedLabels:[],source:"system",userLockedFields:[],version:2,reviewState:"completed"};
const messages=["suggestions","suggestions","important","waiting","fyi","done"].map((workflowState,i)=>({...base,id:"m"+i,subject:"Contract "+i,workflowState,isUnread:i%2===0,triage:{...triage,queue:workflowState==="suggestions"?"needs_reply":workflowState==="important"?"review":workflowState,disposition:workflowState==="done"?"archived":"inbox"}}));
const counts={suggestions:2,important:1,waiting:1,fyi:1,done:1,spam:0,trash:0},unreadCounts={suggestions:1,important:1,waiting:0,fyi:1,done:0,spam:0,trash:0};
const workspace={...initialWorkspace,onboardingComplete:true,emailMessages:messages,emailDrafts:[],emailLabels:labels,connectors:initialWorkspace.connectors.map(c=>c.kind==="gmail"?{...c,status:"connected",emailAuthMethod:"oauth"}:c),emailRoute:{agentEmail:"work@example.com",routeKey:"route",forwardingVerified:true,verificationToken:"fixture"}};
const noop=async()=>{};const manager={userId:"fixture",workspace,loadedWorkspace:workspace,emailForwardingConfirmation:null,refreshEmailSetupState:noop,openEmailWizard:noop,updateWorkspaceState:noop,patchWorkspaceSettings:noop,updateEmailMessageTriage:noop,updatePendingEmailDraft:noop,updatePendingEmailDraftReplyMode:noop,savePendingEmailDraft:noop,rejectPendingEmailDraft:noop,sendPendingEmailDraft:noop,generateDraftForEmailMessage:noop};
window.requests=[];window.fetch=async(url,init)=>{const u=new URL(String(url),location.origin);window.requests.push({url:u.pathname+u.search,method:init?.method||"GET"});
if(u.pathname==="/api/email/follow-ups")return Response.json({enabled:false});
if(u.pathname==="/api/email/accounts")return Response.json({enabled:true,accounts:[{id:base.accountId,email:base.accountEmail,status:"connected",import_since:"2026-10-01T00:00:00Z",last_sync_at:"2026-11-01T00:00:00Z"}]});
if(u.pathname==="/api/email/searches")return Response.json({enabled:false,searches:[]});
if(u.pathname.includes("mailing-lists"))return Response.json({lists:[],scans:[],accounts:[]});
if(u.pathname.includes("inbox-preferences"))return Response.json({filters:[]});
if(u.pathname.includes("inbox/counts"))return Response.json({counts,unreadCounts});
if(u.pathname.includes("labels"))return Response.json({labels:labels.map(l=>({...l,counts:{inbox:6,unread:3,views:counts}}))});
if(u.pathname==="/api/email/messages"){const workflows=u.searchParams.getAll("workflow");return Response.json({messages:messages.filter(m=>(!workflows.length||workflows.includes(m.workflowState)||workflows.includes("fyi")&&m.workflowState==="waiting")&&(u.searchParams.get("unread")!=="true"||m.isUnread)),counts,unreadCounts,countsExact:true,hasMore:false,hasPinned:false,hasUnpinned:true});}
if(u.pathname.includes("/messages/m")){const m=messages.find(m=>u.pathname.includes("/"+m.id));return Response.json(u.pathname.endsWith("/open")?{openedAt:"2026-11-01T01:00:00Z"}:{message:{...m,bodyText:m.preview,thread:[]}});}
if(u.searchParams.get("health")==="true")return Response.json({status:"connected"});
return Response.json({jobs:[]});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><ToastProvider><ManagerWorkspaceContext.Provider value={manager}><InboxRouteSurface/></ManagerWorkspaceContext.Provider></ToastProvider></NextIntlClientProvider>);
` }, bundle: true, write: false, outfile: "inbox-queues-fixture.js", platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "fixture", setup(b) {
    b.onLoad({ filter: /\.module\.css$/ }, args => ({ contents: readFileSync(args.path, "utf8"), loader: "local-css" }));
    b.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "manager", namespace: "fixture" }));
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
    b.onResolve({ filter: /supabase-browser$/ }, () => ({ path: "supabase", namespace: "fixture" }));
    b.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ loader: "tsx", resolveDir: process.cwd(), contents: path === "manager" ? 'import React from "react";export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;' : path === "navigation" ? 'export const usePathname=()=>"/inbox";export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({push:()=>{},replace:()=>{}});' : 'export const createSupabaseBrowserClient=()=>({channel:()=>{const c={on:()=>c,subscribe:()=>c};return c},removeChannel:()=>{}});' }));
  } }] });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});
for (const locale of ["en", "zh-CN"]) for (const width of [390,1280]) test(`attention inbox and following preserve scope: ${locale} ${width}px`, async ({ page }, info) => {
 const errors: string[]=[]; page.on("pageerror",error=>errors.push(error.message));
 await page.setViewportSize({width,height:900});
 await page.route("https://queues.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}#root{display:flex;flex-direction:column;height:100dvh;min-width:0}body{margin:0}</style><main id="root"></main>`}));
 await page.goto(`https://queues.fixture/inbox?locale=${locale}&workflow=important&category=clients&priority=medium&q=contract&accountId=11111111-1111-4111-8111-111111111111`);
 await page.addScriptTag({content:script}); const zh=locale==="zh-CN";
 const mailbox=page.getByRole("button",{name:"Mailbox view: Inbox",exact:true});await expect(mailbox).toBeVisible();await mailbox.click();
 await expect(page.getByRole("group",{name:"Mailbox views",exact:true}).getByRole("button",{name:"Inbox",exact:true})).toHaveAttribute("aria-current","true");await page.keyboard.press("Escape");
 // Phones fold the Mail status chips behind the Filters toggle.
 const phoneFilters=page.locator(".om-inbox-phone-filters-toggle");if(width<=600){await phoneFilters.click();await expect(phoneFilters).toHaveAttribute("aria-expanded","true");}else await expect(phoneFilters).toBeHidden();
 const sections=page.getByRole("group",{name:zh?"邮件状态":"Mail status",exact:true});
 const clear=()=>sections.getByRole("button",{name:zh?"重置邮件状态":"Reset mail status",exact:true}).click();
 const row=(subject:string)=>page.getByRole("option").filter({has:page.locator(".om-inbox-list-row-subject").filter({hasText:subject})});
 await expect(sections.getByRole("button",{name:zh?"待查看":"For review",exact:true})).toHaveAttribute("aria-pressed","true");
 await expect(row("Contract 2")).toBeVisible();const bulk=page.getByRole("toolbar",{name:"Bulk email actions",exact:true}).getByRole("checkbox");await bulk.check();await expect(bulk).toBeChecked();
 await clear();await sections.getByRole("button",{name:"FYI",exact:true}).click();
 await expect.poll(()=>new URL(page.url()).searchParams.getAll("workflow")).toEqual(["fyi"]);await expect(row("Contract 4")).toBeVisible();await expect(bulk).not.toBeChecked();
 for(const [key,value] of [["category","clients"],["q","contract"],["priority","medium"],["accountId","11111111-1111-4111-8111-111111111111"]])expect(new URL(page.url()).searchParams.get(key)).toBe(value);
 await expect(sections.getByRole("button",{name:zh?"等待回复":"Waiting",exact:true})).toHaveCount(0);
 await expect(row("Contract 3")).toBeVisible();
 await clear();await sections.getByRole("button",{name:zh?"已归档":"Archived",exact:true}).click();
 await expect.poll(()=>new URL(page.url()).searchParams.getAll("workflow")).toEqual(["done"]);await expect(row("Contract 5")).toBeVisible();
 await clear();await expect.poll(()=>new URL(page.url()).searchParams.getAll("workflow")).toEqual([]);
 await expect(row("Contract 0")).toBeVisible();await expect(row("Contract 4")).toBeVisible();
 for(const [key,value] of [["category","clients"],["q","contract"],["priority","medium"],["accountId","11111111-1111-4111-8111-111111111111"]])expect(new URL(page.url()).searchParams.get(key)).toBe(value);
 await sections.getByRole("button",{name:zh?"需要行动":"Needs action",exact:true}).click();await sections.getByRole("button",{name:zh?"待查看":"For review",exact:true}).click();
 await expect.poll(()=>new URL(page.url()).searchParams.getAll("workflow").sort()).toEqual(["important","suggestions"]);
 await expect(row("Contract 0")).toBeVisible();await expect(row("Contract 2")).toBeVisible();await expect(row("Contract 4")).toHaveCount(0); expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 expect(await page.evaluate(()=>(window as typeof window & {requests:Array<{url:string}>}).requests.filter(r=>r.url.includes("/commands")).length)).toBe(0);
 await page.screenshot({path:info.outputPath("attention-inbox.png"),fullPage:true});expect(errors).toEqual([]);
});

test("legacy Inbox URLs retain explicit attention-first scope with empty preferences",async({page})=>{
 await page.setViewportSize({width:1280,height:900});
 await page.route("https://queues.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}#root{display:flex;flex-direction:column;height:100dvh;min-width:0}</style><main id="root"></main>`}));
 await page.goto("https://queues.fixture/inbox?locale=en&mailView=inbox");await page.addScriptTag({content:script});
 await expect(page.getByRole("button",{name:"Mailbox view: Inbox",exact:true})).toBeVisible();
 await expect(page.getByRole("option").filter({hasText:"Contract 0"})).toBeVisible();
 await expect(page.getByRole("option").filter({hasText:"Contract 4"})).toHaveCount(0);
 const workflows=await page.evaluate(()=>{const calls=(window as typeof window & {requests:Array<{url:string}>}).requests.filter(r=>r.url.startsWith("/api/email/messages?"));return new URL(calls[0].url,location.origin).searchParams.getAll("workflow")});
 expect(workflows.sort()).toEqual(["important","suggestions"]);
});

test("empty saved preferences keep current Inbox status selection unfiltered",async({page})=>{
 await page.setViewportSize({width:1280,height:900});
 await page.route("https://queues.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}#root{display:flex;flex-direction:column;height:100dvh;min-width:0}</style><main id="root"></main>`}));
 await page.goto("https://queues.fixture/inbox?locale=en");await page.addScriptTag({content:script});
 await expect(page.getByRole("button",{name:"Mailbox view: Inbox",exact:true})).toBeVisible();
 for(const subject of ["Contract 0","Contract 2","Contract 3","Contract 4","Contract 5"])await expect(page.getByRole("option").filter({hasText:subject})).toBeVisible();
 const requests=await page.evaluate(()=>(window as typeof window & {requests:Array<{url:string}>}).requests.filter(request=>request.url.startsWith("/api/email/messages?")));
 expect(new URL(requests[0].url,page.url()).searchParams.getAll("workflow")).toEqual(["suggestions","important","waiting","fyi","done"]);
 await expect(page.getByRole("group",{name:"Mail status",exact:true}).getByRole("button",{name:"Reset mail status",exact:true})).toBeDisabled();
});
