import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
let welcomeCss: string;
const css = readFileSync("src/components/manager-desk/manager-chat.css", "utf8") + menuCss + readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8") + readFileSync("src/components/manager-workspace/recurring-tasks.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import ja from "./messages/ja.json"; import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerConversationSurface} from "./src/components/manager-workspace/ManagerConversationSurface";
import {NavigationSections} from "./src/components/chrome/Sidebar";
import {TodayProjectionHostContext} from "./src/components/today/today-projection-context";
const attention = ["Review the slides", "Approve work hours", "Send the spreadsheet", "Confirm attendance", "Return the form"].map((action, index) => ({
  id: "attention-" + index, subject: action, sender: "Fixture sender",
  triage: { priority: "medium", suggestedAction: action }
}));
const attentionHost = new URLSearchParams(location.search).has("attention") ? {
  failed: {}, inboxMessages: [], projection: { visibleMail: attention, needsActionCount: attention.length }
} : null;
window.calls=[]; let paused=false; let unread=1; let dismissed=[];
const state=()=>({conversationId:"updates",paused,unread,available:true,dismissedEventIds:dismissed});
const updates={id:"updates",title:"Updates",kind:"proactive",titleSource:"manual",createdAt:"2026-10-13T00:00:00Z",updatedAt:"2026-10-13T00:00:00Z"};
const routine={id:"routine",title:"Daily briefing",kind:"email_briefing",status:"active",conversationId:"routine-chat",settings:{timeZone:"Asia/Tokyo"}};
const report=(id,stamp)=>({id,role:"assistant",body:"Briefing "+id,briefing:{reportId:id,routineRunId:id,report:{title:"Report "+id,generatedAt:stamp,windowLabel:"Today",overview:"Routine topic "+id,groups:[]}}});
const history={ordinary:[{id:"chat-user",role:"user",body:"My original question"},{id:"chat-assistant",role:"assistant",body:"The original answer"}],"routine-chat":[report("older","2026-10-16T01:00:00Z"),report("latest","2026-10-17T01:00:00Z")]};
window.failNext=false;window.runs=[];window.slowNext=false;
const recent=new Date(Date.now()-86400000).toISOString();const chat={id:"ordinary",title:"Research chat",kind:"ordinary",titleSource:"manual",createdAt:recent,updatedAt:recent};
window.fixtureManager={userId:"layout-owner",updateWorkspaceState:()=>{},workspace:{...initialWorkspace,chatMessages:[],canonicalMemoryEntries:[]},assistantName:"Mina",checklistCollapsed:true,effectiveOnboardingTodos:[],showSetupGuideGlow:false,handleChecklistCollapse:()=>{},handleChecklistItemClick:()=>{},handleChecklistReopen:()=>{},handleInlineMessageAction:()=>{}};
window.fetch=async(url,init)=>{const u=String(url);window.calls.push({url:u,method:init?.method,body:init?.body?JSON.parse(init.body):undefined});let payload={};
 if(u.startsWith("/api/manager/updates")&&!u.includes("/events/")){if(init?.method==="PATCH"){const b=JSON.parse(init.body);if(b.action==="pause")paused=true;if(b.action==="resume")paused=false;if(b.action==="read")unread=0;if(b.action==="dismiss"||b.action==="mute")dismissed.push(b.eventId);}payload=state();}
 else if(u.includes("/api/manager/updates/events/"))payload={status:"succeeded",actions:[]};
 else if(u==="/api/manager/conversations")payload={conversations:[updates,chat]};
 else if(u.split("?")[0]==="/api/manager/routines")payload={routines:[routine]};
 else if(u==="/api/manager/conversations/updates")payload={messages:[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed."}}]};
 else if(u==="/api/manager/routines/routine")payload={routine,runs:[]};
 else if(u==="/api/manager/chat-runs"&&init?.method!=="POST")payload={runs:window.runs};
 else if(u==="/api/manager/chat-runs"){
  if(window.failNext){window.failNext=false;return new Response(JSON.stringify({error:"Try again"}),{status:503,headers:{"Content-Type":"application/json"}});}
  const b=JSON.parse(init.body);const list=history[b.conversationId];const selected=list.find(m=>m.id===b.replyToMessageId);const replyTo=selected?{messageId:selected.id,preview:selected.body}:undefined;
  if(window.slowNext){window.slowNext=false;const run={id:"slow-run",conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"running",updatedAt:new Date().toISOString(),retryable:false};window.runs=[run];list.push({id:"slow-user",role:"user",body:b.userMessage,chatRunId:run.id});window.completeRun=()=>{list.push({id:"slow-answer",role:"assistant",body:"RA investigation completed"});window.runs=[{...run,status:"succeeded",updatedAt:new Date().toISOString()}];};return new Response(JSON.stringify({run}),{status:202});}
  list.push({id:"sent-user-"+list.length,role:"user",body:b.userMessage,replyTo},{id:"sent-assistant-"+list.length,role:"assistant",body:b.locale==="ja"?"回答を保存しました。":b.locale==="zh-CN"?"回复已保存。":"Reply saved",replyTo});payload={run:{id:"run-"+list.length,conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"succeeded",updatedAt:new Date().toISOString(),retryable:false}};
 }
 else if(history[u.split("/").pop()])payload={messages:history[u.split("/").pop()]};
 else if(u==="/api/email/messages/email-1")payload={message:{id:"email-1",subject:"Interview source",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",bodyText:"Your interview is confirmed. Please acknowledge receipt.",attachments:[]}};
 return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
const locale=new URLSearchParams(location.search).get("locale")||"en";
function App(){const [active,setActive]=React.useState(sessionStorage.getItem("fixture-surface")||"manager");const select=id=>{if(!["manager","updates"].includes(id))return;sessionStorage.setItem("fixture-surface",id);setActive(id)};return <>{!attentionHost && <nav aria-label="Workspace fixture" style={{display:"flex",gap:12}}><NavigationSections active={active} counts={{updates:1}} onSelect={select}/></nav>}<main className="om-main" style={{height:"85vh"}}><section className="om-primary-surface" hidden={active!=="manager"}><ManagerConversationSurface/></section><section className="om-primary-surface" hidden={active!=="updates"}><ManagerConversationSurface updatesOnly active={active==="updates"}/></section></main></>}
let root=createRoot(document.getElementById("root"));const renderApp=()=>root.render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><TodayProjectionHostContext.Provider value={attentionHost}><App/></TodayProjectionHostContext.Provider></NextIntlClientProvider>);renderApp();window.remountChat=()=>{root.unmount();root=createRoot(document.getElementById("root"));renderApp();};
` }, bundle: true, write: false, outdir: "out", loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',},
 plugins: [{ name: "fixture", setup(b) {
 b.onLoad({filter:/manager-welcome-focus\.module\.css$/}, args => ({ contents: readFileSync(args.path, "utf8"), loader: "local-css" }));
 b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}] });
 script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
 welcomeCss = result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});

for (const width of [390, 1280]) {
  test(`Manager welcome scrolls to the fifth request at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 520 });
    await page.route("https://reply.test/**", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}${welcomeCss}</style><div id="root"></div>`,
    }));
    await page.goto("https://reply.test/?attention");
    await page.addScriptTag({ content: script });

    const thread = page.locator(".manager-chat-modern .chat-thread:visible");
    const composer = page.getByRole("textbox", { name: "Message your manager" });
    const list = page.getByRole("region", { name: "What needs you" });
    const lastRequest = list.getByRole("button", { name: /Return the form/ });
    await expect(list.getByRole("heading", { name: "5 things need you" })).toBeAttached();
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await expect(lastRequest).not.toBeInViewport();
    await expect(composer).toBeInViewport();
    const composerTop = (await composer.boundingBox())!.y;

    await thread.hover();
    const threadBounds = (await thread.boundingBox())!;
    const requestBounds = (await lastRequest.boundingBox())!;
    const threadCenter = threadBounds.y + threadBounds.height / 2;
    const requestCenter = requestBounds.y + requestBounds.height / 2;
    await page.mouse.wheel(0, Math.ceil(requestCenter - threadCenter));
    await expect(lastRequest).toBeInViewport({ ratio: 1 });
    expect((await composer.boundingBox())!.y).toBe(composerTop);
    await expect(thread.locator(".jump-to-latest")).toHaveCount(0);
    await lastRequest.click();
    await expect(composer).toHaveValue(/Return the form/);
  });
}

for (const width of [390, 1280]) for (const theme of ["light", "dark"]) test(`Message width and working animation at ${width}px ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route("https://reply.test/**", route => route.fulfill({ contentType: "text/html", body: `<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>` }));
  await page.goto("https://reply.test/");
  await page.addScriptTag({ content: script });
  if (width < 600) {
    await page.getByRole("button", { name: "Open chats" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Research chat", exact: true }).click();
  } else await page.locator(".manager-conversation-rail").getByRole("button", { name: "Research chat", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Message your manager" });
  await composer.fill("what is logistic regression");
  await page.evaluate(() => { (window as any).slowNext = true; });
  await composer.press("Control+Enter");
  const bubble = page.locator("article.message.user:visible").filter({ hasText: "what is logistic regression" }).filter({ has: page.getByRole("button", { name: "Message actions" }) });
  await expect(bubble).toHaveCount(1);
  const dimensions = await bubble.locator(":scope > p").evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el);
    return { lines: range.getClientRects().length, top: el.getBoundingClientRect().top };
  });
  expect(dimensions.lines).toBe(1);
  const actions = bubble.getByRole("button", { name: "Message actions" });
  await bubble.hover();
  await expect(actions).toBeVisible();
  const bounds = await actions.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(dimensions.top);
  await actions.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const spinner = page.locator(".chat-activity svg:visible");
  await expect(spinner).toHaveCSS("animation-name", "chat-activity-spin");
  const initialTransform = await spinner.evaluate(el => getComputedStyle(el).transform);
  await expect.poll(() => spinner.evaluate(el => getComputedStyle(el).transform)).not.toBe(initialTransform);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(spinner).toHaveCSS("animation-name", "none");
  await page.screenshot({ path: info.outputPath("chat-layout.png") });
  await page.evaluate(() => { (window as any).completeRun(); window.dispatchEvent(new Event("focus")); });
  await expect(spinner).toHaveCount(0);
  await composer.fill("Long detail: " + "研究の進捗を確認してください。".repeat(15) + "https://example.com/" + "a".repeat(180));
  await composer.press("Control+Enter");
  const longMessage = page.locator("article.message.user:visible").filter({ hasText: "Long detail:" }).last();
  await expect(longMessage).toBeVisible();
  const longBounds = await longMessage.boundingBox();
  const threadBounds = await page.locator(".manager-chat-modern:visible .chat-thread").boundingBox();
  expect(longBounds!.width).toBeLessThanOrEqual(threadBounds!.width * (width > 760 ? .8 : 1) + 1);
  expect(await longMessage.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
