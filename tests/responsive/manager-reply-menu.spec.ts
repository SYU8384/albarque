import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import ja from "./messages/ja.json"; import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerConversationSurface} from "./src/components/manager-workspace/ManagerConversationSurface";
window.calls=[]; let paused=false; let unread=1; let dismissed=[];
const state=()=>({conversationId:"updates",paused,unread,available:true,dismissedEventIds:dismissed});
const updates={id:"updates",title:"Updates",kind:"proactive",titleSource:"manual",createdAt:"2026-10-13T00:00:00Z",updatedAt:"2026-10-13T00:00:00Z"};
const routine={id:"routine",title:"Daily briefing",kind:"email_briefing",status:"active",conversationId:"routine-chat",settings:{timeZone:"Asia/Tokyo"}};
const report=(id,stamp)=>({id,role:"assistant",body:"Briefing "+id,briefing:{reportId:id,routineRunId:id,report:{title:"Report "+id,generatedAt:stamp,windowLabel:"Today",overview:"Routine topic "+id,groups:[]}}});
const history={ordinary:[{id:"chat-user",role:"user",body:"My original question"},{id:"chat-assistant",role:"assistant",body:"The original answer"}],"routine-chat":[report("older","2026-10-16T01:00:00Z"),report("latest","2026-10-17T01:00:00Z")]};
history.updates=["older","latest"].map((id,index)=>({id,role:"assistant",body:"Briefing "+id,createdAt:"2026-10-"+(16+index)+"T01:00:00Z",proactive:{eventId:id,highlight:{summary:"Briefing "+id,significance:"",nextStep:"",evidence:[]}}}));
window.failNext=false;window.runs=[];window.slowNext=false;
const recent=new Date(Date.now()-86400000).toISOString();const chat={id:"ordinary",title:"Research chat",kind:"ordinary",titleSource:"manual",createdAt:recent,updatedAt:recent};
window.fixtureManager={userId:"reply-owner",updateWorkspaceState:()=>{},workspace:{...initialWorkspace,chatMessages:[],canonicalMemoryEntries:[]},assistantName:"Mina",checklistCollapsed:true,effectiveOnboardingTodos:[],showSetupGuideGlow:false,handleChecklistCollapse:()=>{},handleChecklistItemClick:()=>{},handleChecklistReopen:()=>{},handleInlineMessageAction:()=>{}};
window.fetch=async(url,init)=>{const u=String(url);window.calls.push({url:u,method:init?.method,body:init?.body?JSON.parse(init.body):undefined});let payload={};
 if(u.startsWith("/api/manager/updates/history")){const id=new URL(u,"https://reply.test").searchParams.get("message");payload={conversationId:"updates",readAt:"2020-01-01T00:00:00Z",nextCursor:null,messages:id?history.updates.filter(item=>item.id===id||item.replyTo?.messageId===id):history.updates.filter(item=>item.proactive)};}
 else if(u.startsWith("/api/manager/updates")&&!u.includes("/events/")){if(init?.method==="PATCH"){const b=JSON.parse(init.body);if(b.action==="pause")paused=true;if(b.action==="resume")paused=false;if(b.action==="read")unread=0;if(b.action==="dismiss"||b.action==="mute")dismissed.push(b.eventId);}payload=state();}
 else if(u.includes("/api/manager/updates/events/"))payload={status:"succeeded",actions:[]};
 else if(u==="/api/manager/conversations")payload={conversations:[updates,chat]};
 else if(u.split("?")[0]==="/api/manager/routines")payload={routines:[routine]};
 else if(u==="/api/manager/conversations/updates")payload={messages:[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed."}}]};
 else if(u==="/api/manager/routines/routine")payload={routine,runs:[]};
 else if(u==="/api/manager/chat-runs"&&init?.method!=="POST")payload={runs:window.runs};
 else if(u==="/api/manager/chat-runs"){
  if(window.failNext){window.failNext=false;return new Response(JSON.stringify({error:"Try again"}),{status:503,headers:{"Content-Type":"application/json"}});}
  const b=JSON.parse(init.body);const list=history[b.conversationId];const selected=list.find(m=>m.id===b.replyToMessageId);const replyTo=selected?{messageId:selected.id,preview:selected.body}:undefined;
  if(window.slowNext){window.slowNext=false;const run={id:"slow-run",conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"running",updatedAt:new Date().toISOString(),retryable:false};window.runs=[run];list.push({id:"slow-user",role:"user",body:b.userMessage,clientTurnId:b.clientTurnId});window.completeRun=()=>{list.push({id:"slow-answer",role:"assistant",body:"RA investigation completed",clientTurnId:b.clientTurnId});window.runs=[{...run,status:"succeeded",updatedAt:new Date().toISOString()}];};return new Response(JSON.stringify({run}),{status:202});}
  list.push({id:"sent-user-"+list.length,role:"user",body:b.userMessage,clientTurnId:b.clientTurnId,replyTo},{id:"sent-assistant-"+list.length,role:"assistant",body:b.locale==="ja"?"回答を保存しました。":b.locale==="zh-CN"?"回复已保存。":"Reply saved",clientTurnId:b.clientTurnId,replyTo});payload={run:{id:"run-"+list.length,conversationId:b.conversationId,clientTurnId:b.clientTurnId,status:"succeeded",updatedAt:new Date().toISOString(),retryable:false}};
 }
 else if(history[u.split("/").pop()])payload={messages:history[u.split("/").pop()]};
 else if(u==="/api/email/messages/email-1")payload={message:{id:"email-1",subject:"Interview source",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",bodyText:"Your interview is confirmed. Please acknowledge receipt.",attachments:[]}};
 return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
const locale=new URLSearchParams(location.search).get("locale")||"en";
function App(){const [active,setActive]=React.useState(sessionStorage.getItem("fixture-surface")||"manager");const select=id=>{if(!["manager","updates"].includes(id))return;sessionStorage.setItem("fixture-surface",id);setActive(id)};return <><nav aria-label="Workspace fixture" style={{display:"flex",gap:12}}><button type="button" onClick={()=>select("manager")}>Manager</button><a href="/updates" onClick={event=>{event.preventDefault();select("updates")}}>{locale==="ja"?"アクティビティ履歴":locale==="zh-CN"?"活动历史":"Activity history"}</a></nav><main className="om-main" style={{height:"85vh"}}><section className="om-primary-surface" hidden={active!=="manager"}><ManagerConversationSurface/></section><section className="om-primary-surface" hidden={active!=="updates"}><ManagerConversationSurface updatesOnly active={active==="updates"}/></section></main></>}
let root=createRoot(document.getElementById("root"));const renderApp=()=>root.render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><App/></NextIntlClientProvider>);renderApp();window.remountChat=()=>{root.unmount();root=createRoot(document.getElementById("root"));renderApp();};
` }, bundle: true, write: false, loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',},
 plugins: [{ name: "fixture", setup(b) {
 b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onResolve({filter:/^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="dynamic"?'import React from "react";export default function dynamic(load){const Lazy=React.lazy(()=>load().then(value=>({default:value.default||value})));return props=><React.Suspense fallback={null}><Lazy {...props}/></React.Suspense>}':args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}] });
 script = result.outputFiles[0].text;
});

for(const width of [390,1280]) for(const theme of ["light","dark"]) test(`Manager reply flows at ${width}px ${theme}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
 await page.setViewportSize({width,height:900});await page.route("https://reply.test/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>`}));await page.goto("https://reply.test/");await page.addScriptTag({content:script});
 const select=async(name:string)=>{
  await page.getByRole("button",{name:"Manager",exact:true}).click();
  if(width<600){await page.getByRole("button",{name:"Open chats"}).click();await page.getByRole("dialog").getByRole("button",{name,exact:true}).click();}
  else await page.locator(".manager-conversation-rail").getByRole("button",{name,exact:true}).click();
 };
 const composer=page.getByRole("textbox",{name:"Message your manager"});
 await select("Research chat");await expect(page.getByText("The original answer",{exact:true})).toBeVisible();await composer.fill("Keep this draft");
 const answer=page.locator("article.message").filter({hasText:"The original answer"});
 await answer.click({button:"right",position:{x:20,y:20}});const bounds=await answer.boundingBox();const menuBounds=await page.getByRole("menu").boundingBox();expect(Math.abs(menuBounds!.x-(bounds!.x+20))).toBeLessThan(2);expect(Math.abs(menuBounds!.y-(bounds!.y+20))).toBeLessThan(2);
 await page.getByRole("menuitem",{name:"Reply",exact:true}).click();await expect(composer).toBeFocused();await expect(composer).toHaveValue("Keep this draft");await expect(page.locator(".updates-reply-preview:visible")).toContainText("The original answer");
 await page.getByRole("link",{name:"Activity history",exact:true}).click();await expect(page.getByRole("heading",{name:"Activity history",exact:true})).toBeVisible();
 await expect(page.locator(".updates-reply-preview:visible")).toHaveCount(0);await expect(page.getByText("The original answer",{exact:true})).not.toBeVisible();
 await page.getByRole("button",{name:/^Briefing older/}).click();
 const detail=page.getByRole("dialog",{name:"Mina",exact:true}),updateComposer=detail.getByRole("textbox",{name:"Message Mina",exact:true});
 await expect(updateComposer).toHaveValue("");await expect(detail.getByText("Briefing older",{exact:true})).toBeVisible();await expect(detail.getByText("Briefing latest",{exact:true})).toHaveCount(0);
 await updateComposer.fill("Explain the older briefing");await page.evaluate(()=>{(window as any).failNext=true});await updateComposer.press("Control+Enter");
 await expect(detail.getByRole("alert")).toContainText("Try again");await expect(updateComposer).toHaveValue("Explain the older briefing");await expect(detail.getByText("Briefing older",{exact:true})).toBeVisible();
 await updateComposer.press("Control+Enter");await expect(detail.getByText("Reply saved",{exact:true})).toBeVisible();await expect(updateComposer).toHaveValue("");
 await expect(detail.getByText("Explain the older briefing",{exact:true})).toBeVisible();
 const attempts=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.url==="/api/manager/chat-runs"&&c.method==="POST").map((c:any)=>c.body));
 expect(attempts).toHaveLength(2);for(const sent of attempts)expect(sent).toMatchObject({conversationId:"updates",replyToMessageId:"older",userMessage:"Explain the older briefing"});expect(attempts[1].clientTurnId).toBe(attempts[0].clientTurnId);
 await detail.getByRole("button",{name:"Close",exact:true}).click();
 await select("Research chat");await expect(composer).toHaveValue("Keep this draft");await expect(page.locator(".updates-reply-preview:visible")).toContainText("The original answer");await page.getByRole("button",{name:"Cancel reply"}).click();
 const user=page.locator("article.message.user").filter({hasText:"My original question"});await user.click({button:"right"});await page.getByRole("menuitem",{name:"Reply",exact:true}).click();await composer.fill("Explain my question");await composer.press("Control+Enter");
 await expect(page.locator(".om-primary-surface:visible").getByText("Reply saved",{exact:true})).toBeVisible();await expect(page.locator(".message-reply-reference:visible")).toHaveCount(2);
 const ordinary=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.url==="/api/manager/chat-runs"&&c.method==="POST").at(-1).body);expect(ordinary).toMatchObject({conversationId:"ordinary",replyToMessageId:"chat-user",userMessage:"Explain my question"});
 await page.getByRole("link",{name:"Activity history",exact:true}).click();await select("Research chat");await expect(page.locator(".message-reply-reference:visible")).toHaveCount(2);
 await page.locator("article.message:visible").last().evaluate(el=>el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:innerWidth-1,clientY:innerHeight-1})));
 const edge=await page.getByRole("menu").boundingBox();expect(edge!.x+edge!.width).toBeLessThanOrEqual(width-8);expect(edge!.y+edge!.height).toBeLessThanOrEqual(892);
 await page.screenshot({path:info.outputPath("reply-menu.png"),fullPage:true});await page.keyboard.press("Escape");await expect(page.getByRole("menu")).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
});

for(const width of [390,1280]) test(`background investigation stays with its chat at ${width}px`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
 await page.setViewportSize({width,height:900});await page.route("https://reply.test/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));await page.goto("https://reply.test/");await page.addScriptTag({content:script});
 const select=async(name:string)=>{if(width<600){await page.getByRole("button",{name:"Open chats"}).click();await page.getByRole("dialog").getByRole("button",{name,exact:true}).click();}else await page.locator(".manager-conversation-rail").getByRole("button",{name,exact:true}).click();};
 await select("Research chat");const composer=page.getByRole("textbox",{name:"Message your manager"});
 await composer.fill("Investigate RA offer and contracted hours");await page.evaluate(()=>{(window as any).slowNext=true;});await composer.press("Control+Enter");const activity=page.locator(".chat-thread .chat-activity").filter({hasText:"Preparing a response…"});await expect(activity).toBeVisible();
 await page.evaluate(()=>{const fixture=window as any;fixture.runs=[{...fixture.runs[0],activity:"calendar",updatedAt:new Date().toISOString()}];window.dispatchEvent(new Event("focus"));});
 const calendarActivity=page.locator(".chat-thread .chat-activity").filter({hasText:"Checking your calendar…"});await expect(calendarActivity).toBeVisible();await expect(activity).toHaveCount(0);await expect(page.locator(".om-primary-surface:visible .agent-status")).toHaveCount(0);
 await page.getByRole("link",{name:"Activity history",exact:true}).click();await page.getByRole("button",{name:/^Briefing older/}).click();
 const detail=page.getByRole("dialog",{name:"Mina",exact:true}),draft=detail.getByRole("textbox",{name:"Message Mina",exact:true});await draft.fill("Keep this Updates draft");
 await page.evaluate(()=>{(window as any).completeRun();window.dispatchEvent(new Event("focus"));});
 await expect(detail.getByText("Briefing older",{exact:true})).toBeVisible();await expect(draft).toHaveValue("Keep this Updates draft");await expect(page.getByText("RA investigation completed",{exact:true})).not.toBeVisible();
 await page.evaluate(()=>{(window as any).remountChat();});await page.getByRole("button",{name:/^Briefing older/}).click();
 await expect(page.getByRole("dialog",{name:"Mina",exact:true}).getByRole("textbox",{name:"Message Mina",exact:true})).toHaveValue("Keep this Updates draft");
 await page.getByRole("dialog",{name:"Mina",exact:true}).getByRole("button",{name:"Close",exact:true}).click();
 await page.getByRole("button",{name:"Manager",exact:true}).click();await select("Research chat");await expect(page.getByText("RA investigation completed",{exact:true})).toBeVisible();await expect(calendarActivity).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("background-chat.png"),fullPage:true});
});
for (const [locale, question, reply] of [
  ["zh-CN", "请总结今天收到的邮件。", "回复已保存。"],
  ["ja", "今日届いたメールを要約してください。", "回答を保存しました。"],
]) {
  test(`Manager and Updates use ${locale} in the browser`, async ({ page }) => {
    const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"));
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route("https://locale.test/**", route => route.fulfill({
      contentType: "text/html",
      body: `<html lang="${locale}"><style>${css}</style><div id="root"></div></html>`,
    }));
    await page.goto(`https://locale.test/?locale=${locale}`);
    await page.addScriptTag({ content: script });
    await page.locator(".manager-conversation-rail").getByRole("button", { name: "Research chat", exact: true }).click();
    const composer = page.getByRole("textbox", { name: messages.chat.composer.label });
    await composer.fill(question);
    await composer.press("Control+Enter");
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    const sent = await page.evaluate(() => (window as any).calls.find((call: any) =>
      call.url === "/api/manager/chat-runs" && call.method === "POST")?.body);
    expect(sent).toMatchObject({ locale, userMessage: question });
    await page.getByRole("link", { name: locale === "ja" ? "アクティビティ履歴" : "活动历史", exact: true }).click();
    const monitoring = page.getByRole("switch", { name: messages.managerConversation.updates.monitoringLabel });
    await expect(monitoring).toBeVisible();
    await monitoring.click();
    await expect(monitoring).toHaveAttribute("aria-checked", "false");
    await monitoring.click();
    await expect(monitoring).toHaveAttribute("aria-checked", "true");
    expect(errors).toEqual([]);
  });
}
