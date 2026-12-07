import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
test.use({ hasTouch: true });
let script: string;
declare global {
 interface Window {
  finishOpen: (id: string, ok: boolean) => void;
  readMutationCount: number;
  refreshInbox: () => void;
  holdLists: boolean;
  listResponses: Array<() => void>;
  releaseList: () => void;
  openRequests: string[];
  accountQueries?: string[];
  bulkCalls: number;
  unmountInbox: () => void;
  readUnreadCount: () => number | undefined;
  setServerUnread: (id: string, unread: boolean) => void;
 }
}
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {InboxRouteSurface} from "./src/components/manager-workspace/InboxRouteSurface";
import {Sidebar} from "./src/components/chrome/Sidebar";
import {InboxReadState} from "./src/components/manager-workspace/inbox-read-state";
// Observe the real acknowledgement boundary without changing product behavior.
const reconcileReadState=InboxReadState.prototype.reconcile;
InboxReadState.prototype.reconcile=function(...args){const result=reconcileReadState.apply(this,args);window.readMutationCount=this.mutations.size;return result;};
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import {DraftProgressProvider} from "./src/components/manager-workspace/DraftProgress";
import {ToastProvider,useToast} from "./src/components/primitives/Toast";
import {getCachedInboxUnreadCounts} from "./src/components/manager-workspace/inbox-cache";
import {initialWorkspace} from "./src/lib/sample-workspace";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const body=["Dear Wen,", "", "Thank you for sharing the research proposal. The official database provides the articles we need for a systematic comparison. We can discuss the coding choices and sources at our next meeting.", "", "森田さん、資料を確認しました。分析の方針について、次の打ち合わせで相談しましょう。", "", "Best regards,", "Daichi"].join(String.fromCharCode(10));
const github={id:"label-0",slug:"category-0",name:"GitHub",kind:"custom",status:"active",assignmentState:"applied"};
const triage={queue:"suggested",priority:"medium",disposition:"inbox",flags:[],reason:"Research collaboration",summary:"Discuss sources and coding.",suggestedAction:"Reply",labels:location.search.includes("filterExample=1")?[github]:[],suggestedLabels:[],dismissedLabels:[],source:"fallback",userLockedFields:[],version:2,reviewState:"ready"};
const messages=Array.from({length:7},(_,i)=>({id:"m"+i,provider:"gmail",fromEmail:"morita@example.com",sender:"Daichi Morita",recipients:["wen@example.com"],subject:i===0?"Re: RA in projects on China":"Research follow-up "+i,preview:body,cardPreview:body,cardContentFlags:[],triage,workflowState:"suggestions",verificationMatched:false,attachments:[],receivedAt:"2026-07-23T13:01:00Z",isUnread:true}));
if(sessionStorage.getItem("badgeLanding")) messages[0].isUnread=false;
const countBundle=()=>({suggestions:messages.filter(m=>m.isUnread).length,important:0,waiting:0,fyi:0,done:0,spam:0,trash:0});
const totalCounts={...countBundle(),suggestions:7};
window.openRequests=[];
const opens=new Map();
window.finishOpen=(id,ok=true)=>{const resolve=opens.get(id);if(!resolve)throw Error("No pending open "+id);if(ok)messages.find(m=>m.id===id).isUnread=false;resolve(Response.json(ok?{openedAt:"2026-10-21T00:00:00Z"}:{error:"Save failed"},{status:ok?200:500}));opens.delete(id);};
window.refreshInbox=()=>window.realtime({table:"email_messages",eventType:"INSERT",new:{id:"external"}});
window.holdLists=false;window.listResponses=[];
window.releaseList=()=>window.listResponses.shift()();
window.bulkCalls=0;
window.readUnreadCount=()=>getCachedInboxUnreadCounts("fixture")?.suggestions;
window.setServerUnread=(id,unread)=>{messages.find(m=>m.id===id).isUnread=unread;};
const workspace={...initialWorkspace,onboardingComplete:true,emailMessages:messages,emailDrafts:[],emailLabels:[],connectors:initialWorkspace.connectors.map(c=>c.kind==="gmail"?{...c,status:"connected",emailAuthMethod:"oauth"}:c),emailRoute:{agentEmail:"wen@example.com",routeKey:"route",forwardingVerified:true,verificationToken:"token"}};
const noop=()=>{};
const manager={userId:"fixture",workspace,loadedWorkspace:workspace,emailForwardingConfirmation:null,refreshEmailSetupState:noop,openEmailWizard:noop,updateWorkspaceState:noop,patchWorkspaceSettings:noop,updateEmailMessageTriage:noop,updatePendingEmailDraft:noop,updatePendingEmailDraftReplyMode:noop,savePendingEmailDraft:noop,rejectPendingEmailDraft:noop,sendPendingEmailDraft:noop,generateDraftForEmailMessage:noop};
window.fetch=async(url,init)=>{
 const u=String(url);
 if(u.includes("/api/email/accounts"))return Response.json({enabled:location.search.includes("accountUi=1"),accounts:[{id:"11111111-1111-4111-8111-111111111111",email:"research.account.with.an.extremely.long.address@example.com"},{id:"22222222-2222-4222-8222-222222222222",email:"second@example.com"}]});
 if(u.includes("/messages?"))window.accountQueries=[...(window.accountQueries||[]),u];

 if((u.includes("/api/approvals")||u.includes("/api/review?resource=queue&"))){window.reviewListCalls=(window.reviewListCalls||0)+1;return new Response(JSON.stringify({items:Array.from({length:30},(_,i)=>({kind:"email_reply",id:"legacy-"+i,title:"Legacy reply "+i,reason:"Old automatic suggestion",status:"draft",item_type:"email_reply",source_label:"Source email",group_key:"thread-"+i,view:"suggested",priority:"normal",updated_at:"2026-09-23T00:00:00Z"})),total:256,counts:{suggested:256,attention:256,suggestions:0,later:0,history:40},nextCursor:"30"}));}
 if(u.endsWith("/draft-jobs"))return Response.json({jobs:[]});
 if(u.includes("proposals")){window.analysisCalls=(window.analysisCalls||0)+1;return new Response(JSON.stringify({packet:{id:"packet",title:"Research proposal"}}));}
 if(u.includes("commands"))return new Response(JSON.stringify({message:messages[0]}));
 if(u.includes("health=true"))return new Response(JSON.stringify({status:"connected"}));
 if(u.includes("labels"))return new Response(JSON.stringify({labels:location.search.includes("filterExample=1")?["GitHub","Vercel","Hollin research collaboration"].map((name,i)=>({id:"label-"+i,slug:"category-"+i,name,kind:"custom",status:"active",applicationMode:"auto",description:"",routingInstructions:"",counterexamples:"",createdBy:"user",isPinned:true,isHidden:false,showInUnfilteredInbox:true,counts:{inbox:12+i,unread:i===0?countBundle().suggestions:12+i,actionableUnread:0,views:{suggestions:0,important:0,waiting:0,fyi:0,done:0,spam:0,trash:0}}})):[]}));
 if(u.includes("/inbox/counts"))return Response.json({counts:totalCounts,unreadCounts:countBundle()});
 if(u.includes("/messages?")){const payload=JSON.stringify({messages,counts:totalCounts,unreadCounts:countBundle()});if(window.holdLists)return new Promise(resolve=>window.listResponses.push(()=>resolve(new Response(payload))));return new Response(payload);}
 if(u.endsWith("/open")){const id=u.split("/").at(-2);window.openRequests.push(id);return new Promise(resolve=>opens.set(id,resolve));}
 if(u.endsWith("/bulk")){window.bulkCalls++;const request=JSON.parse(init.body);for(const m of messages)if(request.messageIds?.includes(m.id))m.isUnread=request.action==="mark_unread";return Response.json({updated:request.messageIds,updatedCount:request.messageIds.length});}
 if(u.includes("/messages/m") && !u.includes("?")){const message=messages.find(m=>u.endsWith(m.id));return new Response(JSON.stringify({message:{...message,bodyText:body,hasBlockedRemoteImages:false,blockedRemoteImageCount:0,thread:[{id:message.id,kind:"inbound",fromLabel:"Daichi Morita",fromEmail:message.fromEmail,toEmails:message.recipients,subject:message.subject,bodyText:body,occurredAt:message.receivedAt}]}}));}
 return new Response(JSON.stringify({}));
};
function Notifications(){const {toast}=useToast();window.notify=(tone,body)=>toast({tone,body});return null;}
const root=createRoot(document.getElementById("root"));window.unmountInbox=()=>root.unmount();root.render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><ToastProvider><Notifications/>{location.search.includes("badgeTest=1")?<Sidebar active="inbox" counts={{inbox:7}} onSelect={noop}/>:null}<ManagerWorkspaceContext.Provider value={manager}><DraftProgressProvider userId="fixture"><InboxRouteSurface/></DraftProgressProvider></ManagerWorkspaceContext.Provider></ToastProvider></NextIntlClientProvider>);
` },
    bundle: true, write: false, loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{ name: "fixture", setup(b) {
      b.onResolve({filter: /ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
      b.onResolve({filter: /next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
      b.onResolve({filter: /supabase-browser$/},()=>({path:"supabase",namespace:"fixture"}));
      b.onLoad({filter: /.*/,namespace:"fixture"},({path})=>({loader:"tsx",resolveDir:process.cwd(),contents:path==="manager"?`import React from "react"; export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;`:path==="navigation"?`export const usePathname=()=>"/inbox";export const useSearchParams=()=>new URLSearchParams(window.location.search);export const useRouter=()=>({push:()=>{},replace:()=>{}});`:`export const createSupabaseBrowserClient=()=>({channel:()=>{const c={on:(event,filter,callback)=>{if(filter.table==="email_messages")window.realtime=callback;return c;},subscribe:()=>c};return c;},removeChannel:()=>{}});`}));
    }}],
  });
  script=result.outputFiles[0].text;
});

async function mount(page: Page, width=1280, query="") {
  await page.setViewportSize({width,height:900});
  await page.route("http://inbox.fixture/**", route=>route.fulfill({contentType:"text/html",body:`<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}body{margin:0}#root{display:flex;flex-direction:column;height:100dvh;min-width:0}.om-main-scroll{flex:1;min-height:0}</style><div id="root"></div>`}));
  await page.goto("http://inbox.fixture/inbox?workflow=suggestions"+query);
  await page.addScriptTag({content:script});
  await expect(page.getByRole("listbox",{name:"Inbox messages"}).getByRole("option")).toHaveCount(7);
}
const item=(page: Page,index: number)=>page.getByRole("listbox",{name:"Inbox messages"}).getByRole("option").nth(index);
async function open(page: Page,index: number) {
  const button=item(page,index).locator(".om-inbox-list-row-button");
  if (page.viewportSize()!.width === 390) {
    await button.tap();
    await expect(page.locator(".om-inbox-reading-pane")).toHaveAttribute("data-mobile-open","true");
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  } else { await button.focus(); await page.keyboard.press("Enter"); }
}
async function finish(page: Page,id: string,ok=true) {await page.evaluate(({id,ok})=>window.finishOpen(id,ok),{id,ok});}
test("the sidebar badge opens Needs Action across all accounts with read conversations",async({page})=>{
  await mount(page,1280,"&badgeTest=1&unread=true&category=category-0");
  await page.evaluate(()=>sessionStorage.setItem("badgeLanding","true"));
  await page.getByRole("link",{name:"View Needs Action (7)"}).click();
  await expect(page).toHaveURL("http://inbox.fixture/inbox?workflow=suggestions");
  await page.addScriptTag({content:script});
  await expect(page.getByRole("button",{name:"Needs action",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(item(page,0)).not.toHaveClass(/unread/);
  await expect(page.getByRole("listbox",{name:"Inbox messages"}).getByRole("option")).toHaveCount(7);
  const queries=await page.evaluate(()=>window.accountQueries??[]);
  expect(queries.some(value=>{
    const params=new URL(value,"http://inbox.fixture").searchParams;
    return params.get("workflow")==="suggestions" && params.get("conversations")==="true" &&
      !params.has("unread") && !params.has("category") && !params.has("accountId");
  })).toBe(true);
});
test("unread chip counts update before save and roll back on failure",async({page})=>{
  await mount(page,1280,"&filterExample=1");
  const status=page.getByRole("group",{name:"Mail status"}).getByRole("button",{name:"Needs action"});
  const category=page.getByRole("button",{name:"GitHub",exact:true});
  // Needs action shows its open count, which reading does not change; its unread count is in the description.
  await expect(status).toHaveText(/7$/);
  await expect(status).toHaveAttribute("aria-description",/7 open, 7 unread$/);
  await expect(category).toHaveText(/7$/);
  await open(page,0);
  await expect(status).toHaveText(/7$/);
  await expect(status).toHaveAttribute("aria-description",/7 open, 6 unread$/);
  await expect(category).toHaveText(/6$/);
  await expect(page.getByRole("listbox",{name:"Inbox messages"}).getByRole("option")).toHaveCount(7);
  await finish(page,"m0",false);
  await expect(status).toHaveAttribute("aria-description",/7 open, 7 unread$/);
  await expect(category).toHaveText(/7$/);
});
for(const width of [1280,390]) {
  test(`late open failure preserves another saved read at ${width}px`,async({page},info)=>{
    await mount(page,width);
    await open(page,0);
    await open(page,1);
    await finish(page,"m1");await finish(page,"m0",false);
    await expect(item(page,1)).not.toHaveClass(/unread/);
    await expect(item(page,0)).toHaveClass(/unread/);
    await expect.poll(()=>page.evaluate(()=>window.readUnreadCount())).toBe(6);
    await page.screenshot({path:info.outputPath("read-rollback.png"),fullPage:true});
    await expect(page.getByText("Could not mark email as read. Try opening it again.")).toBeVisible();
  });
  test(`stale refresh cannot restore unread styling at ${width}px`,async({page},info)=>{
    await mount(page,width);
    await page.evaluate(()=>{window.holdLists=true;window.refreshInbox();});
    // At least the realtime refresh is held; a startup reload still in flight on a slow runner may be held too.
    // Every held response is released below, so the stale-response check is the same either way.
    await expect.poll(()=>page.evaluate(()=>window.listResponses.length)).toBeGreaterThanOrEqual(1);
    await open(page,0);
    await open(page,1);
    await finish(page,"m0");await finish(page,"m1");
    await page.evaluate(()=>{window.holdLists=false;while(window.listResponses.length)window.releaseList();window.refreshInbox();});
    await expect(item(page,0)).not.toHaveClass(/unread/);
    await expect(item(page,1)).not.toHaveClass(/unread/);
    await expect.poll(()=>page.evaluate(()=>window.readUnreadCount())).toBe(5);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:info.outputPath("read-stale-refresh.png"),fullPage:true});
    await expect(page.getByRole("listbox",{name:"Inbox messages"}).getByRole("option")).toHaveCount(7);
  });
}
test("repeat opens deduplicate and explicit unread wins over pending open",async({page})=>{
 await mount(page);
 await open(page,0);await open(page,0);
 expect(await page.evaluate(()=>window.openRequests)).toEqual(["m0"]);
 await item(page,0).locator(".om-inbox-list-row-button").click({modifiers:["Shift"]});
 await page.getByRole("button",{name:"Mark",exact:true}).click();
 await page.getByRole("menuitem",{name:"Unread",exact:true}).click();
 await expect(item(page,0)).toHaveClass(/unread/);
 expect(await page.evaluate(()=>window.bulkCalls)).toBe(0);
 await finish(page,"m0");
 await expect.poll(()=>page.evaluate(()=>window.bulkCalls)).toBe(1);
 await expect(item(page,0)).toHaveClass(/unread/);
});
test("unmount prevents late read rollback from changing the old page",async({page})=>{
 await mount(page);await open(page,0);
 await page.evaluate(()=>window.unmountInbox());await finish(page,"m0",false);
 await expect(page.locator("#root")).toBeEmpty();
});

for (const order of [["m0","m1"],["m1","m0"]]) {
 test(`both read saves succeed in order ${order.join(",")}`,async({page})=>{
  await mount(page);await open(page,0);await open(page,1);
  await finish(page,order[0]);await finish(page,order[1]);
  await expect(item(page,0)).not.toHaveClass(/unread/);
  await expect(item(page,1)).not.toHaveClass(/unread/);
  await expect(item(page,1)).toHaveAttribute("aria-selected","true");
  await expect.poll(()=>page.evaluate(()=>window.readUnreadCount())).toBe(5);
 });
}
test("a confirmed save releases protection for a later external unread change",async({page})=>{
 await mount(page);await open(page,0);
 await expect.poll(()=>page.evaluate(()=>window.readMutationCount)).toBe(1);
 await finish(page,"m0");
 // The unread count changes optimistically; wait for the canonical post-save
 // response to retire protection before simulating a later external edit.
 await expect.poll(()=>page.evaluate(()=>window.readMutationCount)).toBe(0);
 await expect.poll(()=>page.evaluate(()=>window.readUnreadCount())).toBe(6);
 await page.evaluate(()=>{window.setServerUnread("m0",true);window.refreshInbox();});
 await expect(item(page,0)).toHaveClass(/unread/);
});
test("a late failure preserves the current search and its selected message",async({page})=>{
 await mount(page);await open(page,0);
 await page.getByRole("searchbox",{name:"Search mail"}).fill("Research");
 await page.getByRole("searchbox",{name:"Search mail"}).press("Enter");
 await expect.poll(()=>page.evaluate(()=>location.search)).toContain("q=Research");
 await open(page,1);await finish(page,"m1");await finish(page,"m0",false);
 await expect(page.getByRole("searchbox",{name:"Search mail"})).toHaveValue("Research");
 await expect(item(page,1)).not.toHaveClass(/unread/);
 await expect(item(page,1)).toHaveAttribute("aria-selected","true");
});
