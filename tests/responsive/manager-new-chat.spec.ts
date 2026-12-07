import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8") + readFileSync("src/components/manager-desk/manager-chat.css", "utf8") + `.welcome-preview-shell{display:grid;grid-template-columns:200px minmax(0,1fr);height:100dvh;overflow:hidden}.welcome-preview-nav{padding:20px 12px;border-right:1px solid var(--line)}.welcome-preview-nav>strong{display:block;margin-bottom:30px}.welcome-preview-nav .om-nav-group{display:block}@media(max-width:760px){.welcome-preview-shell{grid-template-columns:minmax(0,1fr)}.welcome-preview-nav{display:none}}`;
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import ja from "./messages/ja.json"; import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerConversationSurface} from "./src/components/manager-workspace/ManagerConversationSurface";
import {NavigationSections} from "./src/components/chrome/Sidebar";
window.calls=[]; let paused=false; let unread=1; let dismissed=[];
const state=()=>({conversationId:"updates",paused,unread,available:true,dismissedEventIds:dismissed});
const updates={id:"updates",title:"Updates",kind:"proactive",titleSource:"manual",createdAt:"2026-10-13T00:00:00Z",updatedAt:"2026-10-13T00:00:00Z"};
const routine={id:"routine",title:"Daily briefing",kind:"email_briefing",status:"active",conversationId:"routine-chat",settings:{timeZone:"Asia/Tokyo"}};
const report=(id,stamp)=>({id,role:"assistant",body:"Briefing "+id,briefing:{reportId:id,routineRunId:id,report:{title:"Report "+id,generatedAt:stamp,windowLabel:"Today",overview:"Routine topic "+id,groups:[]}}});
const history={ordinary:[{id:"chat-user",role:"user",body:"My original question"},{id:"chat-assistant",role:"assistant",body:"The original answer"}],"routine-chat":[report("older","2026-10-16T01:00:00Z"),report("latest","2026-10-17T01:00:00Z")]};
window.failNext=false;window.runs=[];window.slowNext=false;
const chat={id:"ordinary",title:"Research chat",kind:"ordinary",titleSource:"manual",createdAt:"2026-10-12T00:00:00Z",updatedAt:"2026-10-12T00:00:00Z"};
window.fixtureManager={userId:"fixture-owner",workspace:{...initialWorkspace,chatMessages:[],canonicalMemoryEntries:[]},assistantName:new URLSearchParams(location.search).get("name")||"Kei",checklistCollapsed:true,effectiveOnboardingTodos:[],showSetupGuideGlow:false,handleChecklistCollapse:()=>{},handleChecklistItemClick:()=>{},handleChecklistReopen:()=>{},handleInlineMessageAction:()=>{}};
window.fetch=async(url,init)=>{const u=String(url);window.calls.push({url:u,method:init?.method,body:init?.body?JSON.parse(init.body):undefined});let payload={};
 if(u.startsWith("/api/manager/updates")&&!u.includes("/events/")){if(init?.method==="PATCH"){const b=JSON.parse(init.body);if(b.action==="pause")paused=true;if(b.action==="resume")paused=false;if(b.action==="read")unread=0;if(b.action==="dismiss"||b.action==="mute")dismissed.push(b.eventId);}payload=state();}
 else if(u.includes("/api/manager/updates/events/"))payload={status:"succeeded",actions:[]};
 else if(u==="/api/manager/conversations"&&init?.method==="POST"){const created={...chat,id:"new-owned-chat",title:"New chat",titleSource:"pending"};history[created.id]=[];payload={conversation:created};}
 else if(u==="/api/manager/conversations")payload={conversations:[updates,chat]};
 else if(u.split("?")[0]==="/api/manager/routines")payload={routines:[routine]};
 else if(u==="/api/manager/conversations/updates")payload={messages:[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed."}}]};
 else if(u==="/api/manager/routines/routine")payload={routine,runs:[]};
 else if(u==="/api/manager/chat-runs"&&init?.method!=="POST")payload={runs:window.runs};
 else if(u==="/api/manager/chat-runs"){
  if(window.failNext){window.failNext=false;return new Response(JSON.stringify({error:"Try again"}),{status:503,headers:{"Content-Type":"application/json"}});}
  const b=JSON.parse(init.body);const list=history[b.conversationId];const selected=list.find(m=>m.id===b.replyToMessageId);const replyTo=selected?{messageId:selected.id,preview:selected.body}:undefined;
  if(window.slowNext){window.slowNext=false;const run={id:"slow-run",conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"running",updatedAt:new Date().toISOString(),retryable:false};window.runs=[run];list.push({id:"slow-user",role:"user",body:b.userMessage});window.completeRun=()=>{list.push({id:"slow-answer",role:"assistant",body:"RA investigation completed"});window.runs=[{...run,status:"succeeded",updatedAt:new Date().toISOString()}];};return new Response(JSON.stringify({run}),{status:202});}
  list.push({id:"sent-user-"+list.length,role:"user",body:b.userMessage,chatRunId:"run-"+(list.length+2),replyTo},{id:"sent-assistant-"+list.length,role:"assistant",body:b.locale==="ja"?"回答を保存しました。":b.locale==="zh-CN"?"回复已保存。":"Reply saved",replyTo});payload={run:{id:"run-"+list.length,conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"succeeded",updatedAt:new Date().toISOString(),retryable:false}};
 }
 else if(history[u.split("/").pop()])payload={messages:history[u.split("/").pop()]};
 else if(u==="/api/email/messages/email-1")payload={message:{id:"email-1",subject:"Interview source",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",bodyText:"Your interview is confirmed. Please acknowledge receipt.",attachments:[]}};
 return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
const locale=new URLSearchParams(location.search).get("locale")||"en";
function App(){return <div className="welcome-preview-shell"><aside className="welcome-preview-nav"><strong>Albarque</strong><NavigationSections active="manager" counts={{}} onSelect={()=>{}}/></aside><main className="om-main" style={{gridColumn:"auto",gridRow:"auto"}}><section className="om-primary-surface"><ManagerConversationSurface/></section></main></div>}

let root=createRoot(document.getElementById("root"));const renderApp=()=>root.render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><App/></NextIntlClientProvider>);renderApp();window.remountChat=()=>{root.unmount();root=createRoot(document.getElementById("root"));renderApp();};
` }, bundle: true, write: false, loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',},
 plugins: [{ name: "fixture", setup(b) {
 b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}] });
 script = result.outputFiles[0].text;
});


// Real Manager surface, normal admission payload and history reload; API boundaries
// use fixtures. Actual calendar reads/persistence are covered in route integration.
for (const width of [390,1280]) for (const theme of ["light","dark"]) for (const locale of ["en","zh-CN","ja"]) test(`new chat ${width}px ${theme} ${locale}`, async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.setViewportSize({width,height:900});
  await page.route("https://reply.test/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>`}));
  await page.goto(`https://reply.test/?locale=${locale}&name=Kei`);await page.addScriptTag({content:script});
  const copy=JSON.parse(readFileSync(`messages/${locale}.json`,"utf8"));
  const greeting=locale==="ja"?"こんにちは、Keiです。":locale==="zh-CN"?"你好，我是Kei。":"Hi, I’m Kei.";
  const openNew=async()=>{
    if(width<600){await page.getByRole("button",{name:copy.managerConversation.openChatsAndRoutines}).click();await page.getByRole("dialog").getByRole("button",{name:copy.managerConversation.newChat,exact:true}).click();}
    else await page.locator(".manager-conversation-rail").getByRole("button",{name:copy.managerConversation.newChat,exact:true}).click();
    await expect(page.getByRole("heading",{name:greeting})).toBeVisible();
  };
  await openNew();
  await expect(page.getByText(/Mina/)).toHaveCount(0);
  await expect(page.locator(".manager-chat-starters button")).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const beforeComposer=page.getByRole("textbox",{name:copy.chat.composer.label});
  await expect(beforeComposer).toBeInViewport();
  const box=await beforeComposer.boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(900);
  await page.screenshot({path:info.outputPath("manager-new-chat.png"),fullPage:true});
  for(const index of [0,1]){
    if(index)await openNew();
    await page.locator(".manager-chat-starters button").nth(index).click();
    const composer=page.getByRole("textbox",{name:copy.chat.composer.label});
    await expect(composer).toBeFocused();
    expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.url==="/api/manager/chat-runs"&&c.method==="POST").length)).toBe(index);
    const prompt=await composer.inputValue();
    if(index===0){await composer.fill(prompt);await composer.press("Enter");await expect(composer).toHaveValue(prompt+"\n");expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.url==="/api/manager/chat-runs"&&c.method==="POST").length)).toBe(index);}
    await composer.press("Control+Enter");
    await expect(page.locator("article.message.assistant")).toBeVisible();
    await expect(page.getByRole("heading",{name:greeting})).toHaveCount(0);
    const sent=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.url==="/api/manager/chat-runs"&&c.method==="POST").at(-1).body);
    expect(sent).toMatchObject({mode:"chat",locale,conversationId:"new-owned-chat",userMessage:prompt,clientTimeZone:expect.any(String)});
    expect(sent.replyToMessageId).toBeUndefined();
    await expect(composer).toHaveValue("");
  }
  expect(errors).toEqual([]);
});


for (const width of [390, 1280]) test(`sent message stays anchored ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.route("https://reply.test/**", route => route.fulfill({ contentType: "text/html", body: `<html><style>${css}</style><div id="root"></div></html>` }));
  await page.goto("https://reply.test/?locale=en");
  await page.addScriptTag({ content: script });
  if (width < 600) {
    await page.getByRole("button", { name: "Open chats" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "New chat", exact: true }).click();
  } else await page.locator(".manager-conversation-rail").getByRole("button", { name: "New chat", exact: true }).click();
  await page.evaluate(() => {
    const w = window as any;
    w.release = {};
    w.entered = {};
    const gates = Object.fromEntries(["create", "admit", "history"].map(key => [key, new Promise<void>(resolve => { w.release[key] = resolve; })]));
    w.gates = gates;
    const originalFetch = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input);
      const key = url === "/api/manager/conversations" && init?.method === "POST" ? "create"
        : url === "/api/manager/chat-runs" && init?.method === "POST" ? "admit"
        : url === "/api/manager/conversations/new-owned-chat" ? "history" : undefined;
      if (key) { w.entered[key] = true; await gates[key]; }
      const result = await originalFetch(input, init);
      if (key !== "history") return result;
      const payload = await result.json();
      // A long response must grow below the sent turn without pushing it away.
      for (const message of payload.messages ?? []) if (message.role === "assistant") message.body = "A detailed response.\n\n".repeat(100);
      return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
    };
    w.originalSurface = document.querySelector(".chat-surface");
    w.originalThread = document.querySelector(".chat-thread");
  });
  const composer = page.locator(".composer textarea");
  await composer.fill("Keep my sent message here");
  await composer.press("Control+Enter");
  const sent = page.locator("article.message.user").filter({ hasText: "Keep my sent message here" });
  await expect(sent).toBeVisible();
  await page.evaluate(() => {
    const w = window as any;
    w.sentBubble = document.querySelector("article.message.user");
    w.startY = w.sentBubble.getBoundingClientRect().y;
    w.samples = [];
    w.sample = () => {
      w.samples.push({ connected: w.sentBubble.isConnected, y: w.sentBubble.getBoundingClientRect().y });
      w.frame = requestAnimationFrame(w.sample);
    };
    w.sample();
  });
  for (const key of ["create", "admit", "history"]) {
    await expect.poll(() => page.evaluate(key => Boolean((window as any).entered[key]), key)).toBe(true);
    await expect(sent).toBeVisible();
    await page.evaluate(key => (window as any).release[key](), key);
  }
  await expect(page.locator("article.message.assistant")).toBeVisible();
  await page.waitForTimeout(400); // include every frame of any accidental smooth-scroll animation
  const result = await page.evaluate(() => {
    const w = window as any;
    cancelAnimationFrame(w.frame);
    return { sameSurface: w.originalSurface === document.querySelector(".chat-surface"), sameThread: w.originalThread === document.querySelector(".chat-thread"), sameBubble: w.sentBubble === document.querySelector("article.message.user"), disappeared: w.samples.some((s: any) => !s.connected), samples: w.samples.length, maxMovement: Math.max(...w.samples.map((s: any) => Math.abs(s.y - w.startY))), count: document.querySelectorAll("article.message.user").length };
  });
  expect(result).toMatchObject({ sameSurface: true, sameThread: true, sameBubble: true, disappeared: false, count: 1 });
  expect(result.samples).toBeGreaterThan(10);
  expect(result.maxMovement).toBeLessThanOrEqual(1);
  await expect(sent).toBeInViewport();
  await page.screenshot({ path: info.outputPath("sent-message-stable.png") });
  // Explicit scrolling still works; receiving a reply must not steal it back.
  await page.locator(".chat-thread").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(page.locator(".chat-thread")).toHaveJSProperty("scrollTop", await page.locator(".chat-thread").evaluate(el => el.scrollHeight - el.clientHeight));
});
