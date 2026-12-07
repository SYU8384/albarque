import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let css = readFileSync("src/app/globals.css", "utf8");
let script: string;
// Phones (≤600px) fold flag/unread, sort, accounts, Mailing lists and the chip rows behind a
// Filters toggle; open it before using those controls.
async function showPhoneFilters(page: Page) {
  await expect(page.locator(".om-inbox-mailbox-picker")).toBeVisible();
  const toggle = page.locator(".om-inbox-phone-filters-toggle");
  if (!(await toggle.isVisible())) return;
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {InboxRouteSurface} from "./src/components/manager-workspace/InboxRouteSurface";
import {PrimarySurfaceHost} from "./src/components/manager-workspace/PrimarySurfaceHost";
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import {DraftProgressProvider} from "./src/components/manager-workspace/DraftProgress";
import {ToastProvider,useToast} from "./src/components/primitives/Toast";
import {initialWorkspace} from "./src/lib/sample-workspace";
import {startInboxPreferences} from "./src/components/manager-workspace/inbox/inbox-startup";
import {createHttpTransport} from "./src/lib/product-transport/http";
import {inboxQueryKey,normalizeInboxQuery} from "./src/lib/inbox-query";
import en from "./messages/en.json";
import ja from "./messages/ja.json";
import zh from "./messages/zh-CN.json";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const body=["Dear Wen,", "", "Thank you for sharing the research proposal. The official database provides the articles we need for a systematic comparison. We can discuss the coding choices and sources at our next meeting.", "", "森田さん、資料を確認しました。分析の方針について、次の打ち合わせで相談しましょう。", "", "Best regards,", "Daichi"].join(String.fromCharCode(10));
const triage={queue:"suggested",priority:"medium",disposition:"inbox",flags:[],reason:"Research collaboration",summary:"Discuss sources and coding.",suggestedAction:"Reply",labels:[],suggestedLabels:[],dismissedLabels:[],source:"fallback",userLockedFields:[],version:2,reviewState:"ready"};
const messages=Array.from({length:7},(_,i)=>({id:"m"+i,provider:"gmail",fromEmail:"morita@example.com",sender:"Daichi Morita",recipients:["wen@example.com"],subject:i===0?"Re: RA in projects on China":"Research follow-up "+i,preview:body,cardPreview:body,cardContentFlags:[],triage,workflowState:"suggestions",verificationMatched:false,attachments:[],receivedAt:"2026-07-23T13:01:00Z",isUnread:true}));
const counts={inbox:7,unread:7,actionableUnread:7,done:0,suggested:7,views:{suggestions:7,important:0,waiting:0,fyi:0,done:0,spam:0,trash:0}};
const disconnected=location.search.includes("disconnected=1");
const workspace={...initialWorkspace,onboardingComplete:true,emailMessages:disconnected?[]:messages,emailDrafts:[],emailLabels:[],connectors:disconnected?[]:initialWorkspace.connectors.map(c=>c.kind==="gmail"?{...c,status:"connected",emailAuthMethod:"oauth"}:c),emailRoute:disconnected?null:{agentEmail:"wen@example.com",routeKey:"route",forwardingVerified:true,verificationToken:"token"}};
const noop=()=>{};
const manager={userId:"fixture",workspace,loadedWorkspace:workspace,emailForwardingConfirmation:null,refreshEmailSetupState:noop,openEmailWizard:noop,updateWorkspaceState:update=>{window.followUpWorkspace=update(window.followUpWorkspace||workspace);},patchWorkspaceSettings:noop,updateEmailMessageTriage:noop,updatePendingEmailDraft:noop,updatePendingEmailDraftReplyMode:noop,savePendingEmailDraft:noop,rejectPendingEmailDraft:noop,sendPendingEmailDraft:noop,generateDraftForEmailMessage:noop};
window.fetch=async(url,init)=>{
 const u=String(url);
 if(u.endsWith("/follow-up-task") && init?.method==="DELETE"){ sessionStorage.removeItem(u); return Response.json({taskId:"fixture-follow-up"}); }
 if(u.endsWith("/follow-up-task") && init?.method!=="POST") return Response.json({date:sessionStorage.getItem(u)});
 if(u.endsWith("/follow-up-task") && init?.method==="POST"){
  const body=JSON.parse(init.body);
  const messageId=u.split("/").at(-2);
  sessionStorage.setItem(u,body.deadlineDate);
  window.savedFollowUpRequest={messageId,...body};
  return Response.json({task:{id:"fixture-follow-up",title:body.title,status:"open",deadline:body.deadlineDate,sourceEmailMessageId:messageId}});
 }
 if(location.search.includes("preloaded=1")){
  if(u.includes("view=inbox-settings")){
   window.categorySettingsRequests=(window.categorySettingsRequests||0)+1;
   await new Promise(()=>{});
  }
  if(u.includes("inbox-preferences?firstPage=true")){
   const key=inboxQueryKey(normalizeInboxQuery({workflows:["suggestions"],category:["!github"],conversations:true,includeOutgoing:true}));
   const preloadedMessages=[{...messages[0],subject:"Preloaded Inbox message"},...messages.slice(1)];
   return Response.json({ownerId:"fixture",filters:["q:suggestions"],migratedCategories:["!github"],firstPage:{key,payload:{messages:preloadedMessages,hasPinned:false,hasUnpinned:true}}});
  }
 }
 if(u.includes("/api/email/mailing-lists"))return Response.json({lists:[],scans:[],accounts:[]});
 if(u.endsWith("/open") && init?.method==="POST"){const message=messages.find(m=>u.endsWith("/"+m.id+"/open"));if(!message)throw Error("Unknown fixture message");message.isUnread=false;return Response.json({openedAt:"2026-07-23T14:00:00Z"});}
 if(u.includes("/api/email/accounts") && location.search.includes("accountsUnavailable=1"))return new Response(null,{status:503});
 if(u.includes("/api/email/accounts") && location.search.includes("oneAccount=1"))return Response.json({enabled:true,accounts:[{id:"11111111-1111-4111-8111-111111111111",email:"only@example.com",status:"connected"}]});
 if(u.includes("/api/email/accounts") && location.search.includes("zeroAccounts=1"))return Response.json({enabled:true,accounts:[]});
 if(u.includes("/api/email/accounts"))return Response.json({enabled:location.search.includes("accountUi=1"),accounts:[{id:"11111111-1111-4111-8111-111111111111",email:"research.account.with.an.extremely.long.address@example.com",status:"connected",last_sync_at:new Date().toISOString()},{id:"22222222-2222-4222-8222-222222222222",email:"second@example.com",status:"connected",last_sync_at:new Date().toISOString()}]});
 if(location.search.includes("warmTagSwitch=")){
  const params=new URL(u,location.href).searchParams;
  const categoryExcluded=params.getAll("category").includes("!category-0");
  if(u.includes("/api/email/inbox/counts?")){
   const snapshot={...counts.views,fyi:categoryExcluded?1250:9};
   return Response.json({counts:snapshot,unreadCounts:snapshot});
  }
  if(u.includes("/messages?")){
   const workflows=params.getAll("workflow");
   const statusSwitch=location.search.includes("warmTagSwitch=status");
   const target=statusSwitch
    ? !workflows.includes("fyi") && params.getAll("category").includes("category-0")
    : categoryExcluded && workflows.length===1 && workflows[0]==="fyi";
   if(target){
    window.warmTagRequests=(window.warmTagRequests||0)+1;
    if(window.warmTagRequests>1) await new Promise(resolve=>{window.releaseTagRefresh=resolve;});
    return Response.json({messages:[{...messages[0],subject:"Matching warmed message",workflowState:statusSwitch?"waiting":"fyi"}]});
   }
   return Response.json({messages:[{...messages[0],subject:"Original message",workflowState:"fyi"}]});
  }
 }
 if(u.includes("/api/email/inbox/counts?") && location.search.includes("holdRows=1")){
  window.countRequests=(window.countRequests||0)+1;
  return Response.json({counts,unreadCounts:counts});
 }
 if(u.includes("/messages?") && location.search.includes("holdRows=1") && !window.releaseInboxRows){
  await new Promise(resolve=>{window.releaseInboxRows=resolve;});
 }
 if(u.includes("/messages?"))window.accountQueries=[...(window.accountQueries||[]),u];

 if((u.includes("/api/approvals")||u.includes("/api/review?resource=queue&"))){window.reviewListCalls=(window.reviewListCalls||0)+1;return new Response(JSON.stringify({items:Array.from({length:30},(_,i)=>({kind:"email_reply",id:"legacy-"+i,title:"Legacy reply "+i,reason:"Old automatic suggestion",status:"draft",item_type:"email_reply",source_label:"Source email",group_key:"thread-"+i,view:"suggested",priority:"normal",updated_at:"2026-09-23T00:00:00Z"})),total:256,counts:{suggested:256,attention:256,suggestions:0,later:0,history:40},nextCursor:"30"}));}
 if(u.endsWith("/draft-jobs"))return new Response(JSON.stringify({jobs:[{id:"job-running",eventId:"event-running",messageId:"m0",subject:"Research reply",status:"running",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},{id:"job-ready",eventId:"event-ready",messageId:"m1",subject:"Reply ready for review",status:"succeeded",draftId:"saved-draft",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}]}));
 if(u.includes("proposals")){window.analysisCalls=(window.analysisCalls||0)+1;return new Response(JSON.stringify({packet:{id:"packet",title:"Research proposal"}}));}
 if(u.includes("commands")){
  if(location.search.includes("contextStatus=1")) window.contextStatusRequest={url:u, body:JSON.parse(init.body)};
  return new Response(JSON.stringify({message:messages[0]}));
 }
 if(u.includes("health=true") && location.search.includes("accountsUnavailable=1"))return Response.json({status:"delayed"});
 if(u.includes("health=true"))return new Response(JSON.stringify({status:"connected"}));
 if(u.includes("/api/email/searches"))return new Response(JSON.stringify({enabled:location.search.includes("advancedSearch=1"),searches:[]}));
 if(u.includes("labels"))return new Response(JSON.stringify({labels:location.search.includes("filterExample=1")?["GitHub","Vercel","Hollin research collaboration",...Array.from({length:16},(_,i)=>"Custom category "+(i+1))].map((name,i)=>({id:"label-"+i,slug:"category-"+i,name,kind:"custom",status:"active",applicationMode:"auto",description:"",routingInstructions:"",counterexamples:"",createdBy:"user",isPinned:true,isHidden:false,showInUnfilteredInbox:true,counts:{inbox:12+i,unread:12+i,actionableUnread:0,views:{suggestions:0,important:0,waiting:0,fyi:0,done:0,spam:0,trash:0}}})):[]}));
 if(u.includes("unread"))return new Response(JSON.stringify({counts,unreadCounts:counts}));
 if(u.includes("/messages?") && location.search.includes("emptyInbox=1")){
  return location.search.includes("accountsUnavailable=1")
   ? Response.json({error:"Request failed."},{status:500})
   : Response.json({messages:[]});
 }
 if(u.includes("/messages?"))return window.failInbox?new Response(JSON.stringify({error:"Request failed."}),{status:500}):new Response(JSON.stringify({messages,counts,unreadCounts:counts}));
 if(u.includes("/messages/m") && !u.includes("?")){const message=messages.find(m=>u.endsWith(m.id));return new Response(JSON.stringify({message:{...message,bodyText:body,hasBlockedRemoteImages:false,blockedRemoteImageCount:0,thread:[{id:message.id,kind:"inbound",fromLabel:"Daichi Morita",fromEmail:message.fromEmail,toEmails:message.recipients,subject:message.subject,bodyText:body,occurredAt:message.receivedAt}]}}));}
 return new Response(JSON.stringify({}));
};
function Notifications(){const {toast}=useToast();window.notify=(tone,body)=>toast({tone,body});return null;}
if(location.search.includes("preloaded=1"))startInboxPreferences(createHttpTransport("fixture"),"fixture",new URLSearchParams());
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><ToastProvider><Notifications/><ManagerWorkspaceContext.Provider value={manager}><DraftProgressProvider userId="fixture">{location.search.includes("fromToday=1")?<div className="om-today-update-source"><InboxRouteSurface readerMessageId="m0"/></div>:<PrimarySurfaceHost><InboxRouteSurface/></PrimarySurfaceHost>}</DraftProgressProvider></ManagerWorkspaceContext.Provider></ToastProvider></NextIntlClientProvider>);
` },
    bundle: true, write: false, outfile: "compact-inbox-fixture.js", platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{ name: "fixture", setup(b) {
      b.onLoad({filter:/\.module\.css$/},args=>({contents:readFileSync(args.path,"utf8"),loader:"local-css"}));
      b.onResolve({filter: /^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
      b.onResolve({filter: /ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
      b.onResolve({filter: /next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
      b.onResolve({filter: /supabase-browser$/},()=>({path:"supabase",namespace:"fixture"}));
      b.onLoad({filter: /.*/,namespace:"fixture"},({path})=>({loader:"tsx",resolveDir:process.cwd(),contents:path==="dynamic"?`import React from "react";export default function dynamic(load,options){const Lazy=React.lazy(()=>load().then(Component=>({default:Component})));return props=><React.Suspense fallback={React.createElement(options.loading)}><Lazy {...props}/></React.Suspense>;}`:path==="manager"?`import React from "react"; export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;`:path==="navigation"?`export const usePathname=()=>"/inbox";export const useSearchParams=()=>new URLSearchParams(window.location.search);export const useRouter=()=>({push:()=>{},replace:()=>{}});`:`export const createSupabaseBrowserClient=()=>({channel:()=>{const c={on:()=>c,subscribe:()=>c};return c;},removeChannel:()=>{}});`}));
    }}],
  });
  script=result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});
for (const lane of ["status", "category"]) {
  test(`warmed ${lane} switch uses the matching page and keeps filter tags in place`, async ({ page }) => {
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><div id="root"></div>`,
    }));
    await page.goto(`https://inbox.fixture/inbox?filterExample=1&workflow=fyi&category=category-0&warmTagSwitch=${lane}`);
    await page.addScriptTag({ content: script });
    await expect(page.getByRole("option", { name: /Original message/ })).toBeVisible();
    const status = page.getByRole("group", { name: "Mail status" }).getByRole("button", { name: "FYI" });
    const category = page.getByRole("group", { name: "Categories", exact: true }).getByRole("button", { name: "GitHub" });
    await expect(status).toHaveText(/FYI9$/);
    const before = await Promise.all([status.boundingBox(), category.boundingBox()]);
    await expect.poll(() => page.evaluate(() => (window as any).warmTagRequests ?? 0)).toBe(1);
    await (lane === "status" ? status : category).click();
    await expect.poll(() => page.evaluate(() => Boolean((window as any).releaseTagRefresh))).toBe(true);
    await expect(page.getByRole("option", { name: /Matching warmed message/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /Original message/ })).toHaveCount(0);
    if (lane === "category") await expect(status).toHaveText(/FYI999\+$/);
    expect(await Promise.all([status.boundingBox(), category.boundingBox()])).toEqual(before);
    await page.evaluate(() => (window as any).releaseTagRefresh());
  });
}

for (const width of [390, 1280]) {
  for (const fromToday of [false, true]) {
    test("Follow-up date and status controls in " + (fromToday ? "Today reader" : "Inbox") + " at " + width + "px", async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.route("https://inbox.fixture/**", route => route.fulfill({
        contentType: "text/html",
        body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + '</style><div id="root"></div>',
      }));
      await page.goto("https://inbox.fixture/inbox" + (fromToday ? "?fromToday=1" : ""));
      await page.addScriptTag({ content: script });
      if (!fromToday) await page.getByRole("option", { name: /RA in projects on China/ }).click();

      const reader = page.locator(fromToday ? ".om-today-inbox-reader" : ".om-inbox-reading-pane");
      const phone = width <= 900 && !fromToday;
      const more = reader.getByRole("button", { name: "More", exact: true });
      const controls = phone ? page.getByRole("dialog", { name: "More actions", exact: true }) : reader;
      const followUp = controls.getByRole("button", { name: "Set follow-up date", exact: true });
      const adjustStatus = reader.getByRole("button", { name: "Adjust status", exact: true });
      const reply = reader.getByRole("button", { name: "Reply", exact: true });
      const forward = reader.getByRole("button", { name: "Forward", exact: true });
      await expect(reply).toBeVisible();
      if (phone) {
        await expect(adjustStatus).toHaveCount(0);
        await expect(forward).toHaveCount(0);
        await more.click();
        await expect(controls.getByRole("group", { name: "Adjust status" })).toBeVisible();
        await expect(controls.getByRole("menuitem", { name: "Forward", exact: true })).toBeVisible();
        expect((await followUp.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      } else {
        for (const button of [forward, adjustStatus, followUp]) await expect(button).toBeVisible();
        const [statusBox, followUpBox] = await Promise.all([adjustStatus.boundingBox(), followUp.boundingBox()]);
        expect(followUpBox!.x).toBeGreaterThanOrEqual(statusBox!.x + statusBox!.width);
        expect(Math.abs(followUpBox!.y - statusBox!.y)).toBeLessThan(2);
      }

      await followUp.click();
      await controls.getByLabel("Follow-up date").fill("2026-11-16");
      await expect(followUp).toHaveAttribute("aria-expanded", "true");
      expect(await reader.locator(".om-email-reader-toolbar").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await controls.getByRole("button", { name: "Save follow-up" }).click();
      await expect(controls.getByRole("button", { name: "Follow up on 2026-11-16" })).toHaveAttribute("aria-expanded", "false");
      if (phone) await expect(reader.locator(".om-phone-reader-follow-up")).toContainText("2026-11-16");
      await expect.poll(() => page.evaluate(() => (window as any).savedFollowUpRequest)).toEqual({
        messageId: "m0", title: "Follow up: Re: RA in projects on China", deadlineDate: "2026-11-16", expectedOwnerId: "fixture",
      });
      await expect.poll(() => page.evaluate(() => (window as any).followUpWorkspace?.tasks[0]?.sourceEmailMessageId)).toBe("m0");
      await page.reload();
      await page.addScriptTag({ content: script });
      if (phone) await more.click();
      await controls.getByRole("button", { name: "Follow up on 2026-11-16" }).click();
      await expect(controls.getByLabel("Follow-up date")).toHaveValue("2026-11-16");
      await controls.getByLabel("Follow-up date").fill("2026-11-18");
      await controls.getByRole("button", { name: "Save follow-up" }).click();
      await controls.getByRole("button", { name: "Follow up on 2026-11-18" }).click();
      await controls.getByRole("button", { name: "Clear date" }).click();
      await expect(followUp).toBeVisible();
      await expect.poll(() => page.evaluate(() => (window as any).followUpWorkspace.tasks.filter((task: { id: string }) => task.id === "fixture-follow-up").length)).toBe(0);
    });
  }
}

test("phone Inbox keeps Compose with Filters and gives search its own row at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("https://inbox.fixture/**", route => route.fulfill({
    contentType: "text/html",
    body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + '</style><div id="root"></div>',
  }));
  await page.goto("https://inbox.fixture/inbox?accountUi=1");
  await page.addScriptTag({ content: script });
  const toolbar = page.getByRole("group", { name: "Inbox toolbar" });
  const compose = toolbar.getByRole("button", { name: "Compose", exact: true });
  const filters = toolbar.getByRole("button", { name: /Show filters/ });
  const search = toolbar.getByRole("searchbox", { name: "Search mail" });
  await expect(search).toBeVisible();
  const [composeBox, filtersBox, searchBox] = await Promise.all([compose.boundingBox(), filters.boundingBox(), search.boundingBox()]);
  expect(Math.abs(composeBox!.y - filtersBox!.y)).toBeLessThanOrEqual(3);
  expect(searchBox!.y).toBeGreaterThanOrEqual(composeBox!.y + composeBox!.height);
  expect(searchBox!.width).toBeGreaterThan(135);
});

for (const width of [320, 390, 430]) {
  test(`Japanese phone reader puts message content before routing controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 });
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html",
      body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + '</style><div id="root"></div>',
    }));
    await page.goto("https://inbox.fixture/inbox?locale=ja");
    await page.addScriptTag({ content: script });
    await page.locator(".om-inbox-list-row-button").first().click();
    const reader = page.locator(".om-inbox-reading-pane");
    const body = reader.locator(".email-conversation-body").first();
    await expect(body).toContainText("森田");
    expect((await body.boundingBox())!.y).toBeLessThan(500);
    await expect(reader.getByText("Research collaboration", { exact: true })).toHaveCount(0);
    const more = reader.getByRole("button", { name: "その他", exact: true });
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await more.click();
    const sheet = page.getByRole("dialog", { name: "その他の操作", exact: true });
    await expect(sheet).toBeVisible();
    await sheet.getByText("振り分けの理由", { exact: true }).click();
    await expect(sheet.getByText("Research collaboration", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("cold Inbox starts exact badges after the first message page", async ({ page }) => {
  await page.setViewportSize({ width: 1482, height: 900 });
  await page.route("https://inbox.fixture/**", route => route.fulfill({
    contentType: "text/html",
    body: `<style>${css}body{margin:0}#root{display:flex;flex-direction:column;min-width:0;height:100dvh}</style><main id="root"></main>`,
  }));
  await page.goto("https://inbox.fixture/inbox?q=research&holdRows=1");
  await page.addScriptTag({ content: script });
  await page.waitForFunction(() => Boolean((window as any).releaseInboxRows));
  expect(await page.evaluate(() => (window as any).countRequests ?? 0)).toBe(0);
  const loadingList = page.locator(".om-inbox-message-list");
  const listTop = (await loadingList.boundingBox())!.y;
  await expect(page.getByRole("status", { name: "Loading Inbox" })).toBeVisible();
  await expect(page.getByText("Select a message", { exact: true })).toHaveCount(0);
  const toolbar = page.getByRole("group", { name: "Inbox toolbar" });
  const search = toolbar.getByRole("searchbox");
  const searchTop = (await search.boundingBox())!.y;
  await expect(toolbar.getByRole("button", { name: "Compose", exact: true })).toBeInViewport();

  await page.evaluate(() => (window as any).releaseInboxRows());
  const list = page.getByRole("listbox", { name: "Inbox messages" });
  await expect(list).toBeVisible();
  expect(Math.abs((await list.boundingBox())!.y - listTop)).toBeLessThanOrEqual(2);
  expect(Math.abs((await search.boundingBox())!.y - searchTop)).toBeLessThanOrEqual(2);
  await expect.poll(() => page.evaluate(() => (window as any).countRequests ?? 0)).toBe(1);
});

test("cold Inbox displays the correctly filtered preload without a separate category request", async ({ page }) => {
  await page.route("https://inbox.fixture/**", route => route.fulfill({
    contentType: "text/html",
    body: '<div id="root"></div>',
  }));
  await page.goto("https://inbox.fixture/inbox?preloaded=1");
  await page.addScriptTag({ content: script });
  await expect(page.getByRole("listbox", { name: "Inbox messages" })).toBeVisible();
  await expect(page.getByRole("option", { name: /Preloaded Inbox message/ })).toBeVisible();
  // Inbox can prefetch neighboring views after opening. Only a repeat of the
  // preloaded filter would represent another foreground page request.
  const messageRequests = await page.evaluate(() => ((window as any).accountQueries ?? []) as string[]);
  // The prefetch of the all-status view also carries the category exclusion, so match the preloaded
  // filter exactly: the suggestions status with that exclusion.
  expect(messageRequests.filter(request => {
    const params = new URL(request, page.url()).searchParams;
    return params.getAll("workflow").join(",") === "suggestions" && params.getAll("category").includes("!github");
  })).toEqual([]);
  expect(await page.evaluate(() => (window as any).categorySettingsRequests ?? 0)).toBe(0);
  expect(new URL(page.url()).searchParams.get("category")).toBe("!github");
});

test("right-click Adjust status opens at its menu item and updates that email", async ({ page }) => {
  await page.setViewportSize({ width: 1340, height: 800 });
  await page.route("https://inbox.fixture/**", route => route.fulfill({
    contentType: "text/html",
    body: "<style>" + css + '</style><div id="root"></div>',
  }));
  await page.goto("https://inbox.fixture/inbox?contextStatus=1");
  await page.addScriptTag({ content: script });

  const row = page.locator(".om-inbox-list-row").filter({ hasText: "Research follow-up 2" });
  await row.click({ button: "right" });
  const trigger = page.getByRole("menuitem", { name: "Adjust status", exact: true });
  await expect(trigger).toBeVisible();
  await trigger.evaluate(element => {
    element.addEventListener("click", () => {
      const { left, top } = element.getBoundingClientRect();
      element.ownerDocument.body.dataset.adjustStatusAnchor = JSON.stringify({ left, top });
    }, { once: true });
  });
  await trigger.click();

  const menu = page.getByRole("menu", { name: "Adjust status" });
  const waiting = menu.getByRole("menuitem", { name: "FYI", exact: true });
  await expect(waiting).toBeVisible();
  await expect.poll(async () => {
    const { left, top } = JSON.parse((await page.locator("body").getAttribute("data-adjust-status-anchor"))!);
    const firstOption = await menu.getByRole("menuitem").first().boundingBox();
    return firstOption && Math.max(Math.abs(firstOption.x - left), Math.abs(firstOption.y - top));
  }).toBeLessThan(8);
  await waiting.click();
  await expect.poll(() => page.evaluate(() => (window as any).contextStatusRequest)).toMatchObject({
    url: "/api/email/messages/m2/commands",
    body: { command: "mark_fyi" },
  });
});

for(const [width,height] of [[1809,830],[1280,800],[1050,800],[390,844]]) {
  test(`compact Inbox reader and notifications at ${width}px`,async({page},info)=>{
    const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewportSize({width,height});
    await page.route("https://inbox.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><style>body{margin:0}.fixture-shell{display:grid;grid-template-columns:264px minmax(0,1fr);height:100dvh}.fixture-nav{padding:24px;border-right:1px solid var(--line)}#root{display:flex;flex-direction:column;min-height:0;min-width:0}.om-main-scroll{flex:1;min-height:0}@media(max-width:900px){.fixture-shell{grid-template-columns:1fr}.fixture-nav{display:none}}</style><div class="fixture-shell"><nav class="fixture-nav"><strong>Albarque</strong><p>Manager</p><p>Inbox</p><p>Approvals</p><p>Work</p><p>Relationships</p><p>Knowledge</p></nav><main id="root"></main></div>`}));
    await page.goto("https://inbox.fixture/inbox?q=森田&accountUi=1");
    await page.addScriptTag({content:script});
    await expect(page.getByRole("listbox",{name:"Inbox messages"})).toBeVisible();
    await expect(page.getByRole("searchbox",{name:"Search mail"})).toHaveValue("森田");
    await expect(page.getByRole("button",{name:/Search:/})).toHaveCount(0);
    await page.getByRole("button",{name:"Clear search"}).click();
    await expect(page.getByRole("searchbox",{name:"Search mail"})).toHaveValue("");
    if(width>900){
      const sort=page.getByRole("combobox",{name:"Sort",exact:true});
      await sort.selectOption("priority");
      const trigger=page.getByRole("button",{name:"Advanced search"});
      await trigger.click();
      const refine=page.getByRole("dialog",{name:"Advanced search"});
      await expect(refine).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded","true");
      await expect(page.getByRole("button", { name: "Filters & saved searches" })).toHaveCount(0);
      await expect(refine.getByRole("status")).toContainText("Advanced search isn’t enabled on this server.");
      await expect(refine.getByRole("heading", { name: "Saved searches" })).toHaveCount(0);
      await refine.getByRole("combobox",{name:"Priority",exact:true}).selectOption("medium");
      await trigger.click();
      await expect(refine).toBeHidden();
      await expect(trigger).toHaveAttribute("aria-expanded","false");
      await expect(trigger).toBeFocused();
      await trigger.click();
      await expect(refine).toBeVisible();
      await expect(sort).toHaveValue("priority");
      await expect(refine.getByRole("combobox",{name:"Priority",exact:true})).toHaveValue("medium");
      await page.keyboard.press("Escape");
      await expect(refine).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    if(width<=900)await page.locator(".om-inbox-list-row-button").first().click();
    const pane=page.locator(".om-inbox-reading-pane");
    await expect(pane).toBeVisible();
    if (width > 900) {
      const header = pane.locator(".om-email-reading-pane-card > .om-inbox-reader-header");
      const timeline = header.getByRole("tab", { name: "Timeline", exact: true });
      const graph = header.getByRole("tab", { name: "Graph", exact: true });
      await expect(timeline).toBeVisible();
      await expect(graph).toBeVisible();
      const [timelineBox, graphBox, subjectBox] = await Promise.all([
        timeline.boundingBox(),
        graph.boundingBox(),
        header.getByText("Re: RA in projects on China", { exact: true }).boundingBox(),
      ]);
      expect(graphBox!.y).toBeCloseTo(timelineBox!.y);
      expect(graphBox!.x).toBeGreaterThanOrEqual(timelineBox!.x + timelineBox!.width);
      expect(Math.abs(subjectBox!.y - timelineBox!.y)).toBeLessThanOrEqual(8);
    }
    const actions=(width>900?page.getByRole("group",{name:"Message actions",exact:true}):pane).getByLabel("Actions for Re: RA in projects on China",{exact:true});
    await expect(actions.getByRole("button",{name:"Analyze for proposals"})).toHaveCount(0);
    const responses = pane.getByRole("group", { name: "Reply and forward" });
    const forward = responses.getByRole("button", { name: "Forward", exact: true });
    const reply = responses.getByRole("button", { name: "Reply", exact: true });
    if (width > 900) await expect(forward).toBeVisible();
    else await expect(forward).toHaveCount(0);
    const graph = pane.locator(".om-inbox-reader-header").getByRole("tab", { name: "Graph" });
    await expect(graph).toBeVisible();
    const graphBox = (await graph.boundingBox())!;
    const replyBox = (await reply.boundingBox())!;
    if (width > 900) {
      expect((await forward.boundingBox())!.x).toBeGreaterThan(replyBox.x);
      expect(replyBox.y).toBeGreaterThanOrEqual(graphBox.y + graphBox.height);
    } else {
      expect(replyBox.height).toBeGreaterThanOrEqual(44);
      const contentBox = (await pane.locator(".email-conversation-body").first().boundingBox())!;
      expect(replyBox.y + replyBox.height).toBeLessThanOrEqual(contentBox.y);
      expect(graphBox.y + graphBox.height).toBeLessThanOrEqual(contentBox.y);
    }
    await expect(actions.getByRole("button", { name: /^(Reply|Forward|Adjust status)$/ })).toHaveCount(0);
    if(width>900){
      const list=await page.locator(".om-inbox-message-list").boundingBox();const reader=await pane.boundingBox();
      expect(list!.width).toBeLessThanOrEqual(360);expect(list!.width).toBeGreaterThanOrEqual(280);
      expect(reader!.width).toBeGreaterThan(list!.width);
      const buttons=await actions.getByRole("button").all();
      const positions=await Promise.all(buttons.map(b=>b.boundingBox()));
      expect(new Set(positions.map(p=>Math.round(p!.y))).size).toBe(1);
      const compose = await page.getByRole("button", { name: "Compose", exact: true }).boundingBox();
      if (width >= 1280) {
        expect(positions[0]!.y).toBeCloseTo(compose!.y);
        expect(compose!.x).toBeGreaterThan(positions[0]!.x);
      }
      expect(positions.every(position => position!.height === compose!.height)).toBe(true);
      const strip = page.getByRole("group", { name: "Message actions", exact: true });
      expect(await strip.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false);
      await expect(actions.getByRole("button", {name:"Mark as spam", exact:true})).toHaveCount(0);
      await expect(actions.getByRole("button", {name:"Delete", exact:true})).toHaveCount(0);
      for (const button of buttons) {
        await button.scrollIntoViewIfNeeded();
        expect(await button.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 1));
        })).toBe(true);
      }
      expect(await page.getByRole("button", {name:"Compose", exact:true}).boundingBox()).toEqual(compose);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const row = page.locator(".om-inbox-list-row").first();
      expect(await row.evaluate(el => {
        const outer = el.getBoundingClientRect();
        return Array.from(el.querySelectorAll(".om-inbox-list-row-subject, .om-inbox-list-row-preview-line")).every(text => {
          const box = text.getBoundingClientRect();
          return box.left >= outer.left + 8 && box.right <= outer.right;
        });
      })).toBe(true);
      const toolbar = page.getByRole("group", { name: "Inbox toolbar", exact: true });
      for (const name of ["Flagged", "Unread"]) {
        await toolbar.getByRole("button", { name, exact: true }).hover();
        const tip = toolbar.getByRole("tooltip", { name, exact: true });
        await expect(tip).toBeVisible();
        expect(await tip.evaluate(el => {
          const box = el.getBoundingClientRect();
          const scroller = el.closest(".om-inbox-main-scroll")!.getBoundingClientRect();
          return box.top >= scroller.top && box.bottom <= scroller.bottom &&
            box.left >= scroller.left && box.right <= scroller.right;
        })).toBe(true);
      }
    }
    await page.screenshot({path:info.outputPath("compact-inbox.png"),fullPage:true,animations:"disabled"});
    const moreTrigger = actions.getByRole("button",{name:"More",exact:true});
    await expect(moreTrigger).toHaveText("");
    await expect(moreTrigger).toHaveAttribute("title", "More");
    expect((await moreTrigger.boundingBox())!.width).toBeGreaterThanOrEqual(width <= 900 ? 44 : 36);
    await moreTrigger.focus();await page.keyboard.press("Enter");
    const menu=width<=900?page.getByRole("dialog",{name:"More actions"}):actions;
    await expect(menu.getByRole("menuitem",{name:"Analyze for proposals"})).toHaveCount(0);
    if (width <= 900) await expect(menu.getByRole("menuitem",{name:"Forward",exact:true})).toBeVisible();
    else await expect(menu.getByRole("menuitem",{name:"Forward",exact:true})).toHaveCount(0);
    await expect(menu.getByRole("group", { name: "Adjust status" }).getByRole("menuitem", { name: "FYI" })).toBeVisible();
    await expect(menu.getByRole("menuitem", {name:"Mark as spam", exact:true})).toBeVisible();
    await expect(menu.getByRole("menuitem", {name:"Delete", exact:true})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(actions.getByRole("button",{name:"More",exact:true})).toBeFocused();
    if (width > 900) {
      const compose = page.getByRole("button", {name:"Compose", exact:true});
      const composeBox = await compose.boundingBox();
      const rows = page.locator(".om-inbox-list-row-button");
      await rows.first().click();
      await rows.nth(1).click({modifiers:["Control"]});
      await expect(page.getByText("2 selected", {exact:true})).toBeVisible();
      const bulk = page.getByRole("group", {name:"Message actions", exact:true});
      await expect(bulk.getByRole("button", {name:"Mark as spam", exact:true})).toHaveCount(0);
      await expect(bulk.getByRole("button", {name:"Delete", exact:true})).toHaveCount(0);
      const bulkMore = bulk.getByRole("button", {name:"More", exact:true});
      const bulkBox = (await bulkMore.boundingBox())!;
      if (width >= 1482) expect(bulkBox.y).toBeCloseTo(composeBox!.y);
      expect(bulkBox.height).toBe(composeBox!.height);
      expect(await bulk.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await bulk.evaluate(el => el.clientWidth));
      await expect(compose).toBeInViewport();
      await bulkMore.click();
      await expect(bulk.getByRole("menuitem", {name:"Mark as spam", exact:true})).toBeVisible();
      await expect(bulk.getByRole("menuitem", {name:"Delete", exact:true})).toBeVisible();
      await page.keyboard.press("Escape");
      await bulk.getByRole("button", {name:"Clear", exact:true}).click();
    }
    const before=await pane.boundingBox();
    await page.evaluate(()=>{(window as any).notify("success","Draft discarded.");});
    await expect(page.getByText("Draft discarded.",{exact:true})).toBeVisible();
    const after=await pane.boundingBox();expect(after).toEqual(before);
    const notification=await page.locator(".om-toast").boundingBox();
    expect(notification!.x+notification!.width).toBeGreaterThan(width-40);
    const progress = page.locator(".draft-progress-panel");
    await expect(progress).toBeVisible();
    const panelBox = await progress.boundingBox();
    expect(notification!.y + notification!.height).toBeLessThanOrEqual(panelBox!.y - 7);
    expect(notification!.y).toBeGreaterThanOrEqual(0);
    await page.screenshot({path:info.outputPath("notification.png"),fullPage:true,animations:"disabled"});
    await progress.locator(".draft-progress-heading").click();
    await expect(progress.locator(".draft-progress-heading")).toHaveAttribute("aria-expanded", "false");
    await expect.poll(async () => {
      const toast = await page.locator(".om-toast").boundingBox();
      const panel = await progress.boundingBox();
      return toast!.y + toast!.height <= panel!.y - 7;
    }).toBe(true);
    await page.evaluate(() => { (window as any).notify("error", "Request failed."); });
    await expect(page.getByText("Request failed.", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const region = await page.locator(".om-toast-region").boundingBox();
      const panel = await progress.boundingBox();
      return region!.y + region!.height <= panel!.y - 7;
    }).toBe(true);
    await page.screenshot({ path: info.outputPath("stacked-notifications.png"), fullPage: true, animations: "disabled" });
    await progress.getByRole("button", { name: "Hide progress" }).click();
    await expect(progress).toHaveCount(0);
    await expect.poll(async () => {
      const region = await page.locator(".om-toast-region").boundingBox();
      return height - region!.y - region!.height;
    }).toBeLessThan(60);
    await page.getByRole("button",{name:"Dismiss notification"}).first().click();
    await expect(page.getByText("Draft discarded.",{exact:true})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
  });
}

for (const locale of ["en", "zh-CN"]) for (const width of [1482,390]) {
 test(`legacy reply queue cannot hide Inbox mail: ${locale} ${width}px`, async ({page})=>{
  await page.setViewportSize({width,height:734});
  await page.route("https://inbox.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><style>body{margin:0}#root{display:flex;flex-direction:column;height:100dvh;min-width:0}</style><main id="root"></main>`}));
  await page.goto(`https://inbox.fixture/inbox?locale=${locale}`);
  await page.addScriptTag({content:script});
  const list=page.getByRole("listbox",{name:"Inbox messages"});
  await expect(list).toBeVisible();
  await page.waitForTimeout(500);
  expect((await list.boundingBox())!.height).toBeGreaterThan(200);
  await expect(page.getByText("Legacy reply 0",{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).reviewListCalls||0)).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if(locale==="en" && width===1482){
   await page.getByRole("button", { name: "Mailbox view: Inbox" }).click();
   await page.getByRole("group", { name: "Mailbox views" }).getByRole("button", { name: "Drafts", exact: true }).click();
   const mailbox=page.locator(".om-inbox-content");
   await mailbox.getByRole("button",{name:"Later & history"}).press("Enter");
   await expect(mailbox.getByRole("heading",{name:"History · 40"})).toBeVisible();
   await mailbox.getByRole("combobox",{name:"Suggestion view"}).selectOption("later");
   await expect(mailbox.getByRole("heading",{name:"Later · 0"})).toBeVisible();
   await page.getByRole("button", { name: "Mailbox view: Drafts" }).click();
   await page.getByRole("group", { name: "Mailbox views" }).getByRole("button", { name: "Inbox", exact: true }).click();
   await expect(list).toBeVisible();
   expect((await list.boundingBox())!.height).toBeGreaterThan(200);
  }
 });
}

// Switching mailboxes must never move a toolbar control: Snoozed, Muted, Spam, Trash, Drafts and Sent
// keep the Inbox toolbar, with controls that do not apply disabled in place.
for (const width of [1280, 390]) {
  test(`every mailbox keeps the Inbox toolbar at ${width}px`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><style>body{margin:0}.fixture-shell{display:grid;grid-template-columns:264px minmax(0,1fr);height:100dvh}.fixture-nav{padding:24px;border-right:1px solid var(--line)}#root{display:flex;flex-direction:column;min-height:0;min-width:0}@media(max-width:900px){.fixture-shell{grid-template-columns:1fr}.fixture-nav{display:none}}</style><div class="fixture-shell"><nav class="fixture-nav">Albarque</nav><main id="root"></main></div>`
    }));
    await page.goto("https://inbox.fixture/inbox");
    await page.addScriptTag({ content: script });
    const toolbar = page.getByRole("group", { name: "Inbox toolbar", exact: true });
    await expect(toolbar).toBeVisible();
    const controls = {
      picker: toolbar.locator(".om-inbox-mailbox-picker"),
      // Phones fold these behind Filters; a hidden control measures as null in every mailbox.
      flagged: toolbar.getByRole("button", { name: "Flagged", exact: true, includeHidden: true }),
      sort: toolbar.getByRole("combobox", { name: "Sort", includeHidden: true }),
      mark: toolbar.getByRole("button", { name: "Mark", exact: true, includeHidden: true }),
      search: toolbar.getByRole("searchbox", { name: "Search mail" }),
      advanced: toolbar.getByRole("button", { name: "Advanced search", exact: true }),
      compose: toolbar.getByRole("button", { name: "Compose", exact: true }),
    };
    const layout = async () => Object.fromEntries(await Promise.all(Object.entries(controls).map(async ([name, control]) => {
      const box = await control.count() ? await control.boundingBox() : null;
      return [name, box && [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]];
    })));
    const inbox = await layout();
    expect(inbox.search).not.toBeNull();
    expect(inbox.advanced).not.toBeNull();
    await expect(controls.search).toHaveAttribute("placeholder", "Search mail");
    await toolbar.screenshot({ path: info.outputPath("toolbar-inbox.png") });
    for (const view of ["Snoozed", "Muted", "Spam", "Trash", "Drafts", "Sent"]) {
      await controls.picker.click();
      await page.getByRole("group", { name: "Mailbox views" }).getByRole("button", { name: view, exact: true }).click();
      await expect(page.getByRole("button", { name: `Mailbox view: ${view}` })).toBeVisible();
      await expect(controls.search).toHaveAttribute("placeholder", "Search mail");
      expect(await layout(), view).toEqual(inbox);
      if (view === "Drafts" || view === "Sent") {
        if (width > 600) {
          await expect(controls.flagged).toBeDisabled();
          await expect(controls.sort).toBeDisabled();
          await expect(controls.mark).toBeDisabled();
        }
      }
      await toolbar.screenshot({ path: info.outputPath(`toolbar-${view.toLowerCase()}.png`) });
    }
    expect(errors).toEqual([]);
  });
}

for (const locale of ["en", "zh-CN"]) {
  for (const width of [1482, 1280, 1000, 390]) {
    test(`unified Inbox toolbar ${locale} at ${width}px`, async ({ page }, info) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.setViewportSize({ width, height: 844 });
      await page.route("https://inbox.fixture/**", route => route.fulfill({
        contentType: "text/html",
        body: `<style>${css}</style><style>body{margin:0}.fixture-shell{display:grid;grid-template-columns:264px minmax(0,1fr);height:100dvh}.fixture-nav{padding:24px;border-right:1px solid var(--line)}#root{display:flex;flex-direction:column;min-height:0;min-width:0}@media(max-width:900px){.fixture-shell{grid-template-columns:1fr}.fixture-nav{display:none}}</style><div class="fixture-shell"><nav class="fixture-nav">Albarque</nav><main id="root"></main></div>`
      }));
      await page.goto(`https://inbox.fixture/inbox?locale=${locale}`);
      await page.addScriptTag({ content: script });
      const toolbar = page.getByRole("group", { name: "Inbox toolbar", exact: true });
      const actions = toolbar.getByRole("group", { name: "Mailbox actions", exact: true });
      const search = page.getByRole("searchbox", { name: locale === "zh-CN" ? "搜索邮件" : "Search mail" });
      await expect(toolbar).toBeVisible();
      const phoneToggle = page.locator(".om-inbox-phone-filters-toggle");
      if (width === 390) {
        // Filters closed: mailbox, Filters and Compose share the first row, search is the
        // second, and the chip rows are folded away so mail starts near the top.
        await expect(phoneToggle).toBeVisible();
        await expect(phoneToggle).toHaveAttribute("aria-expanded", "false");
        await expect(toolbar.getByRole("button", { name: "Flagged", exact: true })).toBeHidden();
        await expect(page.getByRole("group", { name: locale === "zh-CN" ? "邮件状态" : "Mail status", exact: true })).toBeHidden();
        await expect(actions.locator(".om-mail-account-picker")).toBeHidden();
        const [pickerBox, toggleBox, composeRowBox, searchRowBox] = await Promise.all([
          toolbar.locator(".om-inbox-mailbox-picker").boundingBox(), phoneToggle.boundingBox(),
          actions.getByRole("button", { name: "Compose", exact: true }).boundingBox(), search.boundingBox(),
        ]);
        expect(toggleBox!.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(toggleBox!.y - pickerBox!.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(composeRowBox!.y - pickerBox!.y)).toBeLessThanOrEqual(2);
        expect(searchRowBox!.y).toBeGreaterThan(pickerBox!.y + pickerBox!.height - 1);
        const firstRow = page.getByRole("option").first();
        await expect(firstRow).toBeVisible();
        expect((await firstRow.boundingBox())!.y).toBeLessThan(260);
        await page.screenshot({ path: info.outputPath("phone-filters-closed.png") });
        await phoneToggle.click();
        await expect(phoneToggle).toHaveAttribute("aria-expanded", "true");
        await expect(page.getByRole("group", { name: locale === "zh-CN" ? "邮件状态" : "Mail status", exact: true })).toBeVisible();
      } else {
        await expect(phoneToggle).toBeHidden();
      }
      await expect(page.locator(".om-inbox-page-header")).toHaveCount(0);
      const heading = toolbar.getByRole("heading", { level: 1 });
      await expect(heading).toHaveCount(1);
      expect((await heading.boundingBox())!.width).toBeLessThanOrEqual(1);
      const mailbox = toolbar.locator(".om-inbox-mailbox-picker");
      const flagged = toolbar.getByRole("button", { name: "Flagged", exact: true });
      const unread = toolbar.getByRole("button", { name: "Unread", exact: true });
      const sort = toolbar.getByRole("combobox");
      const advanced = toolbar.getByRole("button", { name: locale === "zh-CN" ? "高级搜索" : "Advanced search" });
      const compose = actions.getByRole("button", { name: "Compose", exact: true });
      const type = await sort.evaluate(el => {
        const style = getComputedStyle(el);
        return { size: style.fontSize, family: style.fontFamily };
      });
      for (const control of [mailbox, advanced, compose]) {
        await expect(control).toHaveCSS("font-size", type.size);
        await expect(control).toHaveCSS("font-family", type.family);
        await expect(control).toHaveCSS("font-weight", "500");
      }
      await expect(sort).toHaveCSS("font-weight", "500");
      const [mailboxBox, flaggedBox, unreadBox, sortBox, searchBox, advancedBox, composeBox] = await Promise.all(
        [mailbox, flagged, unread, sort, search, advanced, compose].map(control => control.boundingBox()),
      );
      if (width > 600) {
        expect(flaggedBox!.x).toBeGreaterThan(mailboxBox!.x);
        expect(unreadBox!.x).toBeGreaterThan(flaggedBox!.x);
        expect(sortBox!.x).toBeGreaterThan(unreadBox!.x);
      } else {
        // The opened phone filters wrap; each control stays inside the screen.
        for (const box of [flaggedBox, unreadBox, sortBox]) {
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
      }
      expect(advancedBox!.x).toBeGreaterThan(searchBox!.x + searchBox!.width);
      expect(advancedBox!.y).toBeCloseTo(searchBox!.y, -1);
      if (width >= 1280) {
        expect(advancedBox!.y).toBeCloseTo(mailboxBox!.y);
        expect(composeBox!.y).toBeCloseTo(mailboxBox!.y);
      }
      if (width === 390) {
        expect(searchBox!.y).toBeGreaterThan(mailboxBox!.y);
        expect(composeBox!.height).toBeGreaterThanOrEqual(44);
      }

      await mailbox.click();
      const mailboxPopover = page.locator(".om-inbox-mailbox-popover");
      await expect(mailboxPopover).toBeVisible();
      const popoverBox = await mailboxPopover.boundingBox();
      expect(popoverBox!.x).toBeGreaterThanOrEqual(mailboxBox!.x - 1);
      if (width > 900) {
        expect(popoverBox!.x).toBeGreaterThanOrEqual(264);
      }
      await mailbox.click();

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await search.fill("research");
      if (locale === "en" && width === 1482) {
        await expect(toolbar.getByText("Enter to search", { exact: true })).toBeVisible();
      }
      await search.press("Enter");
      await expect(page).toHaveURL(/q=research/);
      await page.getByRole("button", { name: locale === "zh-CN" ? "清除搜索" : "Clear search", exact: true }).click();
      await expect(search).toHaveValue("");
      await page.locator(".om-inbox-controls").screenshot({ path: info.outputPath("toolbar-controls.png") });
      await page.screenshot({ path: info.outputPath("toolbar.png"), fullPage: true });

      await expect(toolbar.locator(".om-page-help-trigger")).toHaveCount(0);

      await expect(actions.getByRole("button", { name: /sync status:/i })).toHaveCount(0);

      const refine = page.getByRole("button", { name: locale === "zh-CN" ? "高级搜索" : "Advanced search", exact: true });
      await refine.click();
      const panel = page.getByRole("dialog", { name: locale === "zh-CN" ? "高级搜索" : "Advanced search" });
      await expect(panel).toBeVisible();
      if (width > 900) await refine.click();
      else {
        // Wait for the mobile dialog's focus effect before sending a keyboard dismissal.
        await expect(panel.locator(".om-inbox-refine-back")).toBeFocused();
        await page.keyboard.press("Escape");
      }
      await expect(panel).toBeHidden();
      await compose.press("Enter");
      const composeDialog = page.getByRole("dialog", { name: "Mail compose and mailbox" });
      await expect(composeDialog.getByRole("heading", { name: "New email", exact: true })).toBeVisible();
      await composeDialog.getByRole("button", { name: "Close mail" }).click();
      await expect(composeDialog).toHaveCount(0);
      for (const name of ["Drafts", "Sent", "Inbox"]) {
        await mailbox.click();
        await page.getByRole("group", { name: "Mailbox views" }).getByRole("button", { name, exact: true }).click();
        await expect(mailbox).toHaveAccessibleName("Mailbox view: " + name);
        if (name !== "Inbox") await expect(page.locator(".om-inbox-inline-mailbox-list")).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
    });
  }
}

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`inbox account selector at ${width}px in ${theme}`, async ({ page }, info) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.setViewportSize({ width, height: 844 });
      await page.route("https://inbox.fixture/**", route => route.fulfill({
        contentType: "text/html",
        body: `<html data-theme="${theme}"><style>${css}body{margin:0}#root{min-width:0}</style><main id="root"></main></html>`,
      }));
      await page.goto("https://inbox.fixture/inbox?accountUi=1");
      await page.addScriptTag({ content: script });
      await showPhoneFilters(page);
      const firstEmail = "research.account.with.an.extremely.long.address@example.com";
      let selector = page.getByRole("button", { name: "All accounts", exact: true });
      await expect(selector).toBeVisible();
      expect(await selector.locator("span").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const accountChevron = await selector.locator("svg.lucide-chevron-down").boundingBox();
      expect(accountChevron?.width).toBe(15);
      const mailboxChevron = await page.getByRole("button", { name: "Mailbox view: Inbox" }).locator("svg.lucide-chevron-down").boundingBox();
      expect(mailboxChevron?.width).toBe(15);
      await selector.focus();
      await selector.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Filter email accounts", exact: true });
      await expect(dialog).toBeVisible();
      const all = dialog.getByRole("checkbox", { name: /^All accounts/ });
      await expect(all).toBeFocused();
      const first = dialog.getByRole("checkbox", { name: new RegExp(firstEmail.replaceAll(".", "\\.")) });
      const second = dialog.getByRole("checkbox", { name: /second@example\.com/ });
      await expect(first).toBeChecked();
      await expect(page.locator(".draft-progress-panel")).toBeVisible();
      await second.uncheck();
      const popup = await dialog.boundingBox();
      expect(popup!.x).toBeGreaterThanOrEqual(0);
      expect(popup!.x + popup!.width).toBeLessThanOrEqual(width);
      await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toHaveCount(0);
      await expect(second).toBeEnabled();
      await second.press("Escape");
      await expect(dialog).not.toBeVisible();
      selector = page.getByRole("button", { name: firstEmail, exact: true });
      await expect(selector).toBeFocused();
      await expect(selector).toHaveAttribute("title", firstEmail);
      await expect.poll(() => page.evaluate(() =>
        (window as any).accountQueries?.some((u: string) => new URL(u, location.origin).searchParams.get("accountId") === "11111111-1111-4111-8111-111111111111")
      )).toBe(true);
      const compose = page.getByRole("button", { name: "Compose", exact: true });
      const selectorBox = (await selector.boundingBox())!;
      const composeBox = (await compose.boundingBox())!;
      if (width > 600) {
        expect(selectorBox.x + selectorBox.width).toBeLessThan(composeBox.x);
        expect(Math.abs(selectorBox.y - composeBox.y)).toBeLessThanOrEqual(2);
      } else {
        // Phones keep Compose on the first row; the account picker is in the opened filters below it.
        expect(selectorBox.y).toBeGreaterThan(composeBox.y + composeBox.height - 1);
        expect(selectorBox.x + selectorBox.width).toBeLessThanOrEqual(width);
      }
      expect(await selector.locator("span").evaluate(el => getComputedStyle(el).textOverflow)).toBe("ellipsis");
      await page.screenshot({ path: info.outputPath("account-selector.png"), fullPage: true });
      await selector.click();
      await second.check();
      await first.uncheck();
      await expect(page.getByRole("button", { name: "second@example.com", exact: true })).toBeEnabled();
      await expect.poll(() => page.evaluate(() =>
        (window as any).accountQueries?.some((u: string) => new URL(u, location.origin).searchParams.get("accountId") === "22222222-2222-4222-8222-222222222222")
      )).toBe(true);
      await all.check();
      await expect(all).toBeEnabled();
      await all.press("Escape");
      await expect.poll(() => page.evaluate(() => {
        const queries = (window as any).accountQueries || [];
        return queries.length > 0 && !new URL(queries[queries.length - 1], location.origin).searchParams.has("accountId");
      })).toBe(true);
      await expect(page.getByRole("button", { name: "All accounts", exact: true })).toHaveAttribute("title", "All accounts");
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(page.getByRole("button", { name: "Compose", exact: true })).toBeInViewport();
      await expect(page.getByRole("button", { name: /sync status:/i })).toHaveCount(0);
    });
  }
}

for (const width of [390, 1280]) {
  test(`Inbox Advanced search opens directly at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html",
      body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}body{margin:0}#root{min-width:0}</style><main id="root"></main>`,
    }));
    await page.goto("https://inbox.fixture/inbox?advancedSearch=1");
    await page.addScriptTag({ content: script });
    await showPhoneFilters(page);

    const search = page.getByRole("searchbox", { name: "Search mail" });
    await expect(search).toBeVisible();
    const sort = page.getByRole("combobox", { name: "Sort", exact: true });
    await expect(sort).toBeVisible();
    expect((await sort.boundingBox())!.y).toBeLessThan((await page.getByRole("group", { name: "Mail status" }).boundingBox())!.y);
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Advanced search", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Advanced search" });
    const from = panel.getByLabel("From", { exact: true });
    await from.fill("alice@example.com");
    await panel.getByRole("combobox", { name: "Priority" }).selectOption("high");
    await expect(panel.getByRole("heading", { name: "Saved searches" })).toBeVisible();
    expect(await panel.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(
      await panel.evaluate(element => element.clientWidth),
    );
    await page.screenshot({ path: info.outputPath("advanced-search.png") });
    await panel.getByRole("button", { name: "Apply search" }).click();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/priority=high/);
    await expect(page.getByText(/Applied search · From: alice@example.com/)).toBeVisible();
    await expect(search).toHaveValue("");
  });
}

for (const locale of ["en", "zh-CN"]) {
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"]) {
      test(`filter groups and management ${locale} ${width} ${theme}`, async ({page}, info) => {
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.setViewportSize({width, height: 844});
        await page.route("https://inbox.fixture/**", route => route.fulfill({
          contentType: "text/html",
          body: `<html data-theme="${theme}"><style>${css}body{margin:0}#root{min-width:0}</style><main id="root"></main></html>`,
        }));
        await page.goto(`https://inbox.fixture/inbox?locale=${locale}&filterExample=1`);
        await page.addScriptTag({content: script});
        await showPhoneFilters(page);
        const zh = locale === "zh-CN";
        const statuses = page.getByRole("group", {name: zh ? "邮件状态" : "Mail status", exact:true});
        const categories = page.getByRole("group", {name: zh ? "分类" : "Categories", exact:true});
        await expect(statuses.getByRole("button", {name: /FYI/})).toBeVisible();
        await expect(categories.getByRole("button", {name: /GitHub/})).toBeVisible();
        const statusChip = statuses.getByRole("button", {name: /FYI/});
        const categoryChip = categories.getByRole("button", {name: /GitHub/});
        await expect(statusChip).toHaveCSS("font-weight", "500");
        await expect(categoryChip).toHaveCSS("font-weight", "500");
        await expect(categoryChip).toHaveCSS("font-size", await statusChip.evaluate(el => getComputedStyle(el).fontSize));
        await expect(categoryChip.getByText("12", { exact: true })).toHaveCSS("font-weight", "400");
        const manageName = zh ? "分类与规则" : "Categories & Rules";
        const allCategories = categories.getByRole("button", {name: zh ? "所有分类" : "All categories", exact:true});
        const clearStatus = statuses.getByRole("button", {name: zh ? "重置邮件状态" : "Reset mail status", exact:true});
        const clearCategories = categories.getByRole("button", {name: zh ? "重置分类" : "Reset categories", exact:true});
        await expect(clearStatus).toBeDisabled();
        await expect(clearCategories).toBeDisabled();
        const statusBox = (await statuses.boundingBox())!;
        const categoryBox = (await categories.boundingBox())!;
        const triggerBox = (await allCategories.boundingBox())!;
        if (width >= 1280) expect(categoryBox.y).toBeCloseTo(statusBox.y, -1);
        else expect(categoryBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height);
        expect(triggerBox.x + triggerBox.width).toBeCloseTo(categoryBox.x + categoryBox.width);

        const categoryRail = categories.locator(".om-inbox-category-rail");
        const categoryStrip = categoryRail.locator(".om-inbox-category-strip");
        await expect(categoryRail).toHaveAttribute("data-overflow-end", "");
        await expect(categoryRail).not.toHaveAttribute("data-overflow-start", "");
        await categoryStrip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        await expect(categoryRail).toHaveAttribute("data-overflow-start", "");
        await expect(categoryRail).not.toHaveAttribute("data-overflow-end", "");
        await categoryStrip.evaluate(el => { el.scrollLeft = 0; });

        const fyi = statuses.getByRole("button", {name: /FYI/});
        const github = categories.getByRole("button", {name: "GitHub", exact:true});
        await fyi.click();
        await github.click();
        await expect(fyi).toHaveAttribute("aria-pressed", "true");
        await expect(github).toHaveAttribute("aria-pressed", "true");
        const activeCategoryBox = (await categories.boundingBox())!;
        const activeStatusBox = (await statuses.boundingBox())!;
        expect(activeCategoryBox.height).toBe(categoryBox.height);
        expect(activeCategoryBox.y - activeStatusBox.y).toBeCloseTo(categoryBox.y - statusBox.y);
        const strip = categoryStrip;
        expect(await strip.evaluate(element => {
          element.scrollLeft = element.scrollWidth;
          return element.scrollLeft;
        })).toBeGreaterThan(0);
        await expect(strip.getByRole("button", {name: "Custom category 16", exact:true})).toBeInViewport();
        expect((await allCategories.boundingBox())!.x).toBeCloseTo(triggerBox.x);

        const resetText = zh ? "重置" : "Reset";
        await clearStatus.hover();
        await expect(clearStatus.getByText(resetText, { exact: true })).toBeVisible();
        expect((await statuses.boundingBox())!.height).toBe(statusBox.height);
        await clearStatus.click();
        await expect(clearStatus.getByText(zh ? "邮件状态" : "Mail status", { exact: true })).toBeVisible();
        await expect(fyi).toHaveAttribute("aria-pressed", "false");
        await expect(github).toHaveAttribute("aria-pressed", "true");
        await fyi.click();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await expect(clearCategories).toBeFocused();
        await expect(clearCategories.getByText(resetText, { exact: true })).toBeVisible();
        await clearCategories.press("Enter");
        await expect(fyi).toHaveAttribute("aria-pressed", "true");
        await expect(github).toHaveAttribute("aria-pressed", "false");
        await expect(clearCategories).toBeDisabled();

        await allCategories.click();
        const manage = page.getByRole("button", {name: manageName, exact:true});
        await expect(manage).toBeVisible();
        await page.screenshot({path: info.outputPath("filters.png")});
        await manage.press("Enter");
        const manager = page.getByRole("dialog", {name: manageName, exact:true});
        await expect(manager).toBeVisible();
        await expect(manager.getByText(zh ? "邮件状态规则" : "Mail status rules", {exact:true})).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(manager).toBeHidden();
        await expect(allCategories).toBeFocused();

        if (width === 390 && locale === "en" && theme === "light") {
          const touch = await page.context().newCDPSession(page);
          await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
          const rowName = clearStatus.getByText("Mail status", { exact: true });
          await expect(rowName.locator("svg")).toBeVisible();
          const box = (await clearStatus.boundingBox())!;
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
          });
          await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await expect(fyi).toHaveAttribute("aria-pressed", "false");
          await expect(rowName.locator("svg")).toBeHidden();
          await touch.detach();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(errors).toEqual([]);
      });
    }
  }
}

for (const width of [390, 1280]) {
  test(`Mailing lists opens from Inbox and returns with filters at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html", body: `<style>${css}</style><main id="root"></main>`
    }));
    const original = "https://inbox.fixture/inbox?workflow=fyi&q=news";
    await page.goto(original);
    await page.addScriptTag({ content: script });
    await showPhoneFilters(page);
    await page.getByRole("link", { name: "Mailing lists", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Mailing lists", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/inbox\/mailing-lists\?/);
    await page.goBack();
    await expect(page).toHaveURL(original);
    await expect(page.getByRole("searchbox", { name: "Search mail" })).toHaveValue("news");
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Mailing lists", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(page).toHaveURL(original);
    await expect(page.getByRole("searchbox", { name: "Search mail" })).toHaveValue("news");
    await expect(page.getByRole("heading", { name: "Mailing lists", exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
test("Inbox ellipsis menu at 1280px", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await page.route("https://inbox.fixture/**", route => route.fulfill({contentType:"text/html",
    body:`<style>${css}body{margin:0}#root{display:flex;flex-direction:column;min-width:0;height:100dvh}</style><main id="root"></main>`}));
  await page.goto("https://inbox.fixture/inbox");
  await page.addScriptTag({content:script});
  const trigger = page.getByRole("button",{name:"More",exact:true});
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveText("");
  await expect(trigger).toHaveAttribute("title","More");
  expect((await trigger.boundingBox())!.width).toBeGreaterThanOrEqual(36);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded","true");
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded","false");
  await expect(trigger).toBeFocused();
});


for (const fixture of [
  "accountsUnavailable=1",
  "disconnected=1&zeroAccounts=1",
  "zeroAccounts=1",
  "oneAccount=1",
  "accountUi=1",
  "",
]) {
  test("stable empty Inbox toolbar " + (fixture || "legacy"), async ({ page }) => {
    await page.setViewportSize({ width: 1482, height: 900 });
    await page.route("https://inbox.fixture/**", route => route.fulfill({
      contentType: "text/html",
      body: '<style>' + css + 'body{margin:0}</style><main id="root"></main>',
    }));
    await page.goto("https://inbox.fixture/inbox?emptyInbox=1&" + fixture);
    await page.addScriptTag({ content: script });
    const toolbar = page.getByRole("group", { name: "Inbox toolbar", exact: true });
    const mark = toolbar.getByRole("button", { name: "Mark", exact: true });
    const more = toolbar.getByRole("button", { name: "More", exact: true });
    const accounts = toolbar.getByRole("button", { name: "All accounts", exact: true });
    await expect(accounts).toBeVisible();
    await expect(mark).toBeDisabled();
    await expect(more).toBeDisabled();
    await expect(page.getByRole("button", { name: /Gmail sync status/ })).toHaveCount(0);
    const search = toolbar.getByRole("searchbox");
    const markBox = (await mark.boundingBox())!;
    const moreBox = (await more.boundingBox())!;
    expect(markBox.x).toBeLessThan(moreBox.x);
    expect(Math.abs(markBox.y - moreBox.y)).toBeLessThanOrEqual(2);
    expect(markBox.x).toBeLessThan((await search.boundingBox())!.x);
    expect((await accounts.boundingBox())!.x).toBeGreaterThan((await search.boundingBox())!.x);
    await accounts.click();
    const dialog = page.getByRole("dialog", { name: "Filter email accounts" });
    await expect(dialog).toBeVisible();
    if (fixture === "accountsUnavailable=1") {
      await expect(dialog.getByText("Could not load email accounts.")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Could not load messages" })).toBeVisible();
      await dialog.getByRole("button", { name: /Gmail sync status: Catching up/ }).click();
      const sync = dialog.getByRole("dialog", { name: "Gmail sync details" });
      await expect(sync.getByRole("button", { name: "Sync now" })).toBeEnabled();
    }
    if (fixture === "oneAccount=1") await expect(dialog.getByText("only@example.com")).toBeVisible();
    if (fixture.includes("zeroAccounts=1")) await expect(dialog.getByText("Connect an email account in Settings.")).toBeVisible();
  });
}
