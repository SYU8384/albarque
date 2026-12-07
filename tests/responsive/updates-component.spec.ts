import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global {
 interface Window { extraMessage: boolean; failToggle: boolean; holdToggle: boolean; releaseToggle: () => void; }
}
let script: string;
const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8") + readFileSync("src/components/today/today.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import {initialWorkspace} from "./src/lib/sample-workspace";
import {UpdatesHighlight} from "./src/components/manager-workspace/UpdatesHighlight";import {UpdatesMessageActions} from "./src/components/manager-workspace/UpdatesMessageActions";
import {ManagerConversationSurface} from "./src/components/manager-workspace/ManagerConversationSurface";
window.calls=[]; window.failToggle=false; window.holdToggle=false; window.extraMessage=false; let paused=false; let unread=1; let dismissed=[]; let readAt=new URLSearchParams(location.search).has("read")?"2026-10-14T00:00:00Z":"2026-10-13T01:00:00Z";
const state=()=>({conversationId:"updates",paused,readAt,unread,available:!new URLSearchParams(location.search).has("unavailable"),dismissedEventIds:dismissed,health:{state:"paused",pausedAt:"2026-10-21T00:55:29Z"}});
const updates={id:"updates",title:"Updates",kind:"proactive",titleSource:"manual",createdAt:"2026-10-13T00:00:00Z",updatedAt:"2026-10-13T00:00:00Z"};
const chat={id:"ordinary",title:"Research chat",kind:"ordinary",titleSource:"manual",createdAt:"2026-10-12T00:00:00Z",updatedAt:"2026-10-12T00:00:00Z"};
window.fixtureManager={userId:"updates-browser-owner",updateWorkspaceState:()=>{},workspace:{...initialWorkspace,chatMessages:[],canonicalMemoryEntries:[]},assistantName:"Mina",checklistCollapsed:true,effectiveOnboardingTodos:[],showSetupGuideGlow:false,handleChecklistCollapse:()=>{},handleChecklistItemClick:()=>{},handleChecklistReopen:()=>{},handleInlineMessageAction:()=>{}};
window.fetch=async(url,init)=>{const u=String(url);window.calls.push({url:u,method:init?.method});let payload={};
 if(u.startsWith("/api/manager/updates/history")){
 const messages=[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Graduate Office",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed.",highlight:{summary:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",significance:"",nextStep:"",evidence:[{messageId:"email-1",quote:"Your interview is confirmed. Please acknowledge receipt."}]}}}];
 if(window.extraMessage)messages.push({...messages[0],id:"later",body:"Later personal request",createdAt:"2026-10-13T03:00:00Z",proactive:{...messages[0].proactive,eventId:"later-event",highlight:{...messages[0].proactive.highlight,summary:"Later personal request"}}});
 payload={conversationId:"updates",messages,readAt,nextCursor:null};
 }
 else if(u.startsWith("/api/manager/updates")&&!u.includes("/events/")){if(init?.method==="PATCH"){const b=JSON.parse(init.body);if(b.action==="pause"||b.action==="resume"){if(window.failToggle)return new Response(JSON.stringify({error:"Save failed"}),{status:500,headers:{"Content-Type":"application/json"}});if(window.holdToggle)await new Promise(resolve=>window.releaseToggle=resolve);}if(b.action==="pause")paused=true;if(b.action==="resume")paused=false;if(b.action==="read"){unread=0;readAt=window.extraMessage?"2026-10-13T03:00:00Z":"2026-10-13T02:44:00Z";}if(b.action==="dismiss"||b.action==="mute")dismissed.push(b.eventId);}payload=state();}
 else if(u.includes("/api/manager/updates/events/"))payload={status:"succeeded",actions:[]};
 else if(u==="/api/manager/conversations")payload={conversations:[updates,chat]};
 else if(u==="/api/manager/routines")payload={routines:[]};
 else if(u==="/api/manager/conversations/updates")payload={messages:[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Graduate Office <personal-request-and-appointments@very-long-university-department.example.org>",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed.",highlight:{summary:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",significance:"",nextStep:"",evidence:[{messageId:"email-1",quote:"Your interview is confirmed. Please acknowledge receipt."}]}}}]};
 else if(u==="/api/manager/conversations/ordinary")payload={messages:[]};
 else if(u==="/api/email/messages/email-1")payload={message:{id:"email-1",subject:"Interview source",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",bodyText:"Your interview is confirmed. Please acknowledge receipt.",attachments:[]}};
 if(u==="/api/manager/conversations/updates"&&window.extraMessage)payload.messages.push({id:"later",role:"assistant",body:"Later personal request",createdAt:"2026-10-13T03:00:00Z",proactive:{...payload.messages[0].proactive,eventId:"later-event"}});
 return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
const locale=new URLSearchParams(location.search).get("locale")||"en";
// Presentation-only cases supply parent callbacks; history/detail cases use the real route owner.
function HighlightFixture(){const [message,setMessage]=React.useState(),[dismissed,setDismissed]=React.useState(false),[input,setInput]=React.useState(""),[reply,setReply]=React.useState(false),[focus,setFocus]=React.useState(0);const field=React.useRef();React.useEffect(()=>{fetch("/api/manager/conversations/updates").then(r=>r.json()).then(value=>setMessage(value.messages[0]));},[]);React.useEffect(()=>{if(focus)field.current?.focus();},[focus]);return <>{message&&<UpdatesHighlight message={message} busy={false} actions={<UpdatesMessageActions message={message} dismissed={dismissed}/>} onReply={()=>{setReply(true);setFocus(v=>v+1);}} onDraft={()=>{throw Error("No draft action authorized")}} onAction={async action=>{await fetch("/api/manager/updates",{method:"PATCH",body:JSON.stringify({action,eventId:message.proactive.eventId})});setDismissed(true);}} dismissed={dismissed}/>}<textarea ref={field} aria-label={locale==="en"?"Message your manager":"给 Manager 发消息"} value={input} onChange={e=>setInput(e.target.value)}/>{reply&&<div className="updates-reply-preview"><span>Interview invitation</span><button onClick={()=>setReply(false)}>{locale==="en"?"Cancel reply":"取消回复"}</button></div>}</>}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><main className="om-main" style={{height:"95vh"}}><section className="om-primary-surface">{new URLSearchParams(location.search).has("legacy")?<HighlightFixture/>:<ManagerConversationSurface updatesOnly/>}</section></main></NextIntlClientProvider>);
` }, bundle: true, write: false, loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',},
 plugins: [{ name: "fixture", setup(b) {
 b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/InboxRouteSurface$/},()=>({path:"source",namespace:"fixture"}));
 b.onResolve({filter:/^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="source"?'import React from "react";export function InboxRouteSurface({readerMessageId}){const [message,setMessage]=React.useState();React.useEffect(()=>{fetch("/api/email/messages/"+readerMessageId).then(r=>r.json()).then(p=>setMessage(p.message));},[readerMessageId]);return <p>{message?.bodyText}</p>}':args.path==="dynamic"?'import React from "react";export default function dynamic(load){const Lazy=React.lazy(()=>load().then(value=>({default:value.default||value})));return props=><React.Suspense fallback={null}><Lazy {...props}/></React.Suspense>}':args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}] });
 script = result.outputFiles[0].text;
});
for (const width of [390, 1280]) test(`Updates controls and draft at ${width}px`, async ({page}, info) => {
 await page.setViewportSize({width,height:1000});await page.route("https://updates.test/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto("https://updates.test/?message=highlight");await page.addScriptTag({content:script});
 await expect(page.locator(".updates-health")).toHaveCount(0);await expect(page.locator(".manager-conversation-rail")).toHaveCount(0);
 const detail=page.getByRole("dialog",{name:"Mina",exact:true});await expect(detail).toBeVisible();
 await expect(detail.getByText(/Your application has progressed/)).toBeVisible();
 const composer=detail.getByRole("textbox",{name:"Message Mina",exact:true});await composer.fill("Keep my reply draft.");
 const source=detail.getByRole("button",{name:"Original email",exact:true});await source.click();
 await expect(detail.getByText("Your interview is confirmed. Please acknowledge receipt.",{exact:true})).toBeVisible();
 expect(page.url()).toBe("https://updates.test/?message=highlight");
 const bounds=(await detail.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("updates-email-preview.png"),fullPage:true});
 await detail.getByRole("button",{name:"Back to Mina",exact:true}).click();await expect(source).toBeFocused();await expect(composer).toHaveValue("Keep my reply draft.");
 await source.click();await page.keyboard.press("Escape");await expect(detail).toHaveCount(0);
 const monitoring=page.getByRole("switch",{name:"Automatic activity monitoring",exact:true});await monitoring.click();await expect(monitoring).toHaveAttribute("aria-checked","false");await monitoring.click();await expect(monitoring).toHaveAttribute("aria-checked","true");
 await page.getByRole("button",{name:/^You have been invited to an interview/}).click();await expect(composer).toHaveValue("Keep my reply draft.");
 await composer.fill("Help me reply to this interview invitation.");await page.reload();await page.addScriptTag({content:script});
 await expect(composer).toHaveValue("Help me reply to this interview invitation.");
 await detail.getByRole("button",{name:"Hide update from Today",exact:true}).click();await expect(detail.getByText("Hidden from Today; linked actions remain unchanged.",{exact:true})).toBeVisible();
 await detail.getByRole("button",{name:"Close",exact:true}).click();await expect(page.getByRole("button",{name:/^You have been invited to an interview/})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath("updates.png"),fullPage:true});
 expect(await page.evaluate(()=>window.calls.some(c=>c.url==="/api/agent"||c.url.includes("/send")||c.url.includes("/draft")))).toBe(false);
});
for (const locale of ["en", "zh-CN"]) for (const theme of ["light", "dark"]) for (const width of [390, 1280]) {
 test(`compact Updates actions in ${locale} ${theme} at ${width}px`, async ({page}, info) => {
  const labels = locale === "en" ? { view: "View email", close: "Close email", menu: "Message actions", ask: "Ask about this", dismiss: "Not important", dismissed: "Dismissed", composer: "Message your manager", cancel: "Cancel reply" } : { view: "查看邮件", close: "关闭邮件", menu: "消息操作", ask: "询问这条提醒", dismiss: "不重要", dismissed: "已忽略", composer: "给 Manager 发消息", cancel: "取消回复" };
  await page.setViewportSize({ width, height: 900 });
  await page.route("https://compact.test/**", route => route.fulfill({contentType: "text/html", body: `<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>`}));
  await page.goto(`https://compact.test/?legacy=1&locale=${locale}`);
  await page.addScriptTag({content: script});
  const card = page.locator(".updates-highlight");
  await expect(card).toBeVisible();
  await expect(card.locator(".updates-highlight-primary")).toHaveCount(0);
  await expect(card.getByRole("button", {name: labels.ask, exact: true})).toHaveCount(0);
  const source = card.getByRole("button", {name: labels.view, exact: true});
  await expect(source).toHaveCSS("border-top-width", "0px");
  await expect(source).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await card.locator(".updates-message-actions").evaluate(el => parseFloat(getComputedStyle(el).marginTop))).toBeLessThanOrEqual(4);
  const timeBounds = await card.locator("time").boundingBox();
  const sourceBounds = await source.boundingBox();
  expect(timeBounds && sourceBounds && sourceBounds.y > timeBounds.y).toBeTruthy();
  if (width === 390) expect(sourceBounds!.height).toBeGreaterThanOrEqual(44);
  const composer = page.getByRole("textbox", {name: labels.composer});
  await composer.fill("Keep my unfinished question");
  await card.getByRole("button", {name: labels.menu}).click();
  const ask = page.getByRole("menuitem", {name: labels.ask});
  await expect(ask).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem",{name:locale === "en" ? "Details" : "详情",exact:true})).toBeFocused();
  await page.keyboard.press("Home");
  await expect(ask).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Keep my unfinished question");
  await expect(page.locator(".updates-reply-preview")).toBeVisible();
  await page.getByRole("button", {name: labels.cancel}).click();
  await card.click({button: "right"});
  await expect(page.getByRole("menuitem", {name: labels.ask})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("button", {name: labels.menu})).toBeFocused();
  const beforeUrl = page.url();
  await source.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("Your interview is confirmed. Please acknowledge receipt.").filter({visible:true})).toBeVisible();
  await page.getByRole("button", {name: labels.close, exact: true}).click();
  await expect(source).toBeFocused();
  await source.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(source).toBeFocused();
  await expect(composer).toHaveValue("Keep my unfinished question");
  expect(page.url()).toBe(beforeUrl);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path: info.outputPath("compact-active.png"), fullPage:true});
  await card.getByRole("button", {name: labels.menu}).click();
  await page.getByRole("menuitem", {name: labels.dismiss, exact:true}).click();
  await expect(card.getByText(labels.dismissed, {exact:true})).toBeVisible();
  await expect(card.locator(".updates-highlight-primary")).toHaveCount(0);
  await expect(source).toHaveCSS("border-top-width", "0px");
  await card.getByRole("button", {name: labels.menu}).click();
  await expect(page.getByRole("menuitem", {name: labels.ask})).toBeVisible();
  await page.keyboard.press("Escape");
  await page.screenshot({path: info.outputPath("compact-dismissed.png"), fullPage:true});
  expect(await page.evaluate(() => window.calls.some(c => c.url === "/api/agent" || c.url.includes("/send") || c.url.includes("/draft")))).toBe(false);
 });
}

for (const locale of ["en","zh-CN"]) for (const width of [390,1280]) test("monitoring and new updates in "+locale+" at "+width+"px", async ({page},info) => {
 const labels=locale==="en"?{monitor:"Automatic activity monitoring",fresh:"New updates",error:"Could not save activity monitoring settings. Please try again.",connect:"Connect email to receive personal highlights."}:{monitor:"自动监测活动",fresh:"新动态",error:"无法保存活动监测设置，请重试。",connect:"连接邮箱以接收重要个人邮件。"};
 await page.setViewportSize({width,height:900});
 await page.clock.install();
 await page.route("https://monitoring.test/**", route=>route.fulfill({contentType:"text/html",body:"<style>"+css+"</style><div id='root'></div>"}));
 await page.goto("https://monitoring.test/?locale="+locale);await page.addScriptTag({content:script});
 const toggle=page.getByRole("switch",{name:labels.monitor});
 await expect(toggle).toBeVisible();
 await expect(page.getByRole("separator",{name:labels.fresh})).toBeVisible();
 expect(await page.evaluate(()=>window.calls.filter(c=>c.method==="PATCH").length)).toBe(0);
 // Read acknowledgement and fresh polling must not move the visit divider.
 await page.evaluate(()=>window.extraMessage=true);
 await page.clock.runFor(60050);
 await expect(page.getByText("Later personal request").filter({visible:true})).toBeVisible();
 await expect(page.getByRole("separator",{name:labels.fresh})).toHaveCount(1);
 expect(await page.locator(".updates-new-divider").evaluate(el=>el.nextElementSibling?.classList.contains("om-update-message-card"))).toBe(true);
 await page.evaluate(()=>window.failToggle=true);
 await toggle.click();await expect(page.getByText(labels.error)).toBeVisible();
 await expect(toggle).toHaveAttribute("aria-checked","true");
 await page.evaluate(()=>{window.failToggle=false;window.holdToggle=true});
 // Reach the switch through keyboard navigation to verify focus-visible.
 await page.locator("body").click({position:{x:1,y:1}});
 for(let i=0;i<30 && !await toggle.evaluate(el=>el===document.activeElement);i++)await page.keyboard.press("Tab");
 await expect(toggle).toBeFocused();await expect(toggle).toHaveCSS("outline-style","solid");
 await page.keyboard.press("Space");await expect(toggle).toBeDisabled();await expect(toggle).toHaveAttribute("aria-checked","true");
 await page.clock.runFor(60050);await expect(toggle).toBeDisabled();
 await page.evaluate(()=>window.releaseToggle());await expect(toggle).toHaveAttribute("aria-checked","false");await expect(toggle).toBeEnabled();await expect(page.getByText(labels.error)).toHaveCount(0);
 const box=await toggle.boundingBox();expect(box!.height).toBeGreaterThanOrEqual(44);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("monitoring.png"),fullPage:true});
 await page.goto("https://monitoring.test/?locale="+locale+"&read=1&unavailable=1");await page.addScriptTag({content:script});
 await expect(toggle).toBeDisabled();await expect(page.getByText(labels.connect)).toBeVisible();await expect(page.getByRole("separator",{name:labels.fresh})).toHaveCount(0);
});
