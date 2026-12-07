import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global {
 interface Window { extraMessage: boolean; failToggle: boolean; holdToggle: boolean; releaseToggle: () => void; }
}
let script: string;
const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerConversationSurface} from "./src/components/manager-workspace/ManagerConversationSurface";
window.calls=[]; window.failToggle=false; window.holdToggle=false; window.extraMessage=false; let paused=false; let unread=1; let dismissed=[]; let readAt=new URLSearchParams(location.search).has("read")?"2026-10-14T00:00:00Z":"2026-10-13T01:00:00Z";
let routine={id:"briefing",title:"Research briefing",description:"Research",kind:"email_briefing",status:"active",conversationId:"report-history",createdAt:"2026-11-01T00:00:00Z",updatedAt:"2026-11-03T00:00:00Z",nextRunAt:"2026-11-04T00:30:00Z",settings:{cadence:"weekdays",localTime:"09:30",timeZone:"Asia/Tokyo",scope:"all_recent",detail:"concise",format:"grouped_inbox",language:"default",selection:{instructionText:"Research",instructionVersion:"v1",settingsSignature:JSON.stringify(["all_recent","concise","grouped_inbox","default"]),categoryIds:[],categoryNames:[],confirmed:true}}};
const state=()=>({conversationId:"updates",paused,readAt,unread,available:!new URLSearchParams(location.search).has("unavailable"),dismissedEventIds:dismissed,health:{state:"paused",pausedAt:"2026-10-21T00:55:29Z"}});
const updates={id:"updates",title:"Updates",kind:"proactive",titleSource:"manual",createdAt:"2026-10-13T00:00:00Z",updatedAt:"2026-10-13T00:00:00Z"};
const chat={id:"ordinary",title:"Research chat",kind:"ordinary",titleSource:"manual",createdAt:"2026-10-12T00:00:00Z",updatedAt:"2026-10-12T00:00:00Z"};
window.fixtureManager={userId:"scheduled-retirement-owner",updateWorkspaceState:()=>{},workspace:{...initialWorkspace,chatMessages:[],canonicalMemoryEntries:[]},assistantName:"Mina",checklistCollapsed:true,effectiveOnboardingTodos:[],showSetupGuideGlow:false,handleChecklistCollapse:()=>{},handleChecklistItemClick:()=>{},handleChecklistReopen:()=>{},handleInlineMessageAction:()=>{}};
window.fetch=async(url,init)=>{const u=String(url);window.calls.push({url:u,method:init?.method});let payload={};
 if(u.startsWith("/api/manager/updates/history")){
 const reports=[{id:"saved-report",role:"assistant",body:"Saved research report",createdAt:"2026-11-03T00:00:00Z",proactive:{eventId:"saved",highlight:{summary:"Saved research report",significance:"",nextStep:"",evidence:[]}}},{id:"older-report",role:"assistant",body:"Earlier research report",createdAt:"2026-11-02T00:00:00Z",proactive:{eventId:"older",highlight:{summary:"Earlier research report",significance:"",nextStep:"",evidence:[]}}}];
 const id=new URL(u,location.origin).searchParams.get("message");payload={conversationId:"updates",readAt:"2020-01-01",nextCursor:null,messages:id?reports.filter(item=>item.id===id):reports};
 }
 else if(u.startsWith("/api/manager/updates")&&!u.includes("/events/")){if(init?.method==="PATCH"){const b=JSON.parse(init.body);if(b.action==="pause"||b.action==="resume"){if(window.failToggle)return new Response(JSON.stringify({error:"Save failed"}),{status:500,headers:{"Content-Type":"application/json"}});if(window.holdToggle)await new Promise(resolve=>window.releaseToggle=resolve);}if(b.action==="pause")paused=true;if(b.action==="resume")paused=false;if(b.action==="read"){unread=0;readAt=window.extraMessage?"2026-10-13T03:00:00Z":"2026-10-13T02:44:00Z";}if(b.action==="dismiss"||b.action==="mute")dismissed.push(b.eventId);}payload=state();}
 else if(u.includes("/api/manager/updates/events/"))payload={status:"succeeded",actions:[]};
 else if(u==="/api/manager/conversations")payload={conversations:[updates,chat]};
 else if(u.startsWith("/api/manager/routines?"))payload={routines:[routine]};
 else if(u==="/api/manager/routines/briefing"){
   if(init?.method==="DELETE"){if(window.failToggle)return new Response(JSON.stringify({error:"This briefing is running. Try again."}),{status:409,headers:{"Content-Type":"application/json"}});routine={...routine,status:"paused",deletedAt:new Date().toISOString(),nextRunAt:undefined};}
   if(init?.method==="PATCH"){const body=JSON.parse(init.body);routine={...routine,...body};}
   payload={routine,runs:[]};
 }
 else if(u==="/api/manager/conversations/report-history")payload={messages:[{id:"older-report",role:"assistant",body:"# Earlier research report",createdAt:"2026-11-02T00:00:00Z",briefing:{routineRunId:"older-run",reportId:"older"}},{id:"saved-report",role:"assistant",body:"# Saved research report",createdAt:"2026-11-03T00:00:00Z",briefing:{routineRunId:"run",reportId:"report"}}]};
 else if(u==="/api/manager/conversations/updates")payload={messages:[{id:"highlight",role:"assistant",body:"You have been invited to an interview.\\n\\nYour application has progressed.\\n\\nConfirm receipt with the office.",createdAt:"2026-10-13T02:44:00Z",proactive:{eventId:"event",sourceMessageId:"email-1",sender:"Graduate Office <personal-request-and-appointments@very-long-university-department.example.org>",receivedAt:"2026-10-13T02:40:00Z",details:"The office requests receipt confirmation. No attachment was reviewed."}}]};
 else if(u==="/api/manager/conversations/ordinary")payload={messages:[]};
 else if(u==="/api/email/messages/email-1")payload={message:{id:"email-1",subject:"Interview source",sender:"Office",receivedAt:"2026-10-13T02:40:00Z",bodyText:"Your interview is confirmed. Please acknowledge receipt.",attachments:[]}};
 if(u==="/api/manager/conversations/updates"&&window.extraMessage)payload.messages.push({id:"later",role:"assistant",body:"Later personal request",createdAt:"2026-10-13T03:00:00Z",proactive:{...payload.messages[0].proactive,eventId:"later-event"}});
 return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
};
const locale=new URLSearchParams(location.search).get("locale")||"en";
function App(){const [surface,setSurface]=React.useState("manager");return <><nav aria-label="Workspace fixture"><button onClick={()=>setSurface("manager")}>Manager</button><button onClick={()=>setSurface("updates")}>Updates</button></nav><main className="om-main" style={{height:"90vh"}}><section className="om-primary-surface" hidden={surface!=="manager"}><ManagerConversationSurface/></section><section className="om-primary-surface" hidden={surface!=="updates"}><ManagerConversationSurface updatesOnly active={surface==="updates"}/></section></main></>}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><App/></NextIntlClientProvider>);
` }, bundle: true, write: false, loader: { ".css": "empty", ".module.css": "empty" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',},
 plugins: [{ name: "fixture", setup(b) {
 b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="dynamic"?'import React from "react";export default function dynamic(load){const Lazy=React.lazy(()=>load().then(value=>({default:value.default||value})));return props=><React.Suspense fallback={null}><Lazy {...props}/></React.Suspense>}':args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}] });
 script = result.outputFiles[0].text;
});

for (const width of [390,1280]) for (const locale of ["en","zh-CN"]) for (const dark of [false,true]) test(`retired briefing controls and retained reports ${width} ${locale} ${dark?"dark":"light"}`,async({page},info)=>{
  const copy=JSON.parse(readFileSync(`messages/${locale}.json`,"utf8")).managerConversation;
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.setViewportSize({width,height:1000});
  await page.route("https://briefings.test/**",route=>route.fulfill({contentType:"text/html",body:`<html lang="${locale}" data-theme="${dark?"dark":"light"}"><style>${css}</style><div id="root"></div></html>`}));
  await page.goto(`https://briefings.test/?locale=${locale}`);await page.addScriptTag({content:script});
  const ordinary=page.getByRole("textbox",{name:locale==="en"?"Message your manager":"给 Manager 发消息",exact:true});
  await ordinary.fill("Unfinished Manager question");
  await page.getByRole("button",{name:"Updates",exact:true}).click();
  await expect(page.getByRole("heading",{name:locale==="en"?"Activity history":"活动历史",exact:true})).toBeVisible();
  await expect(page.getByRole("tab",{name:copy.briefingTab.title,exact:true})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:copy.scheduledBriefings.title,exact:true})).toHaveCount(0);
  for(const name of [copy.routine.editRoutine,copy.routine.pause,copy.routine.resume,copy.routine.deleteBriefing])await expect(page.getByRole("button",{name,exact:true})).toHaveCount(0);
  const monitoring=page.getByRole("switch",{name:copy.updates.monitoringLabel,exact:true});
  await expect(monitoring).toHaveAttribute("aria-checked","true");
  await page.evaluate(()=>window.failToggle=true);await monitoring.click();
  await expect(page.getByRole("alert")).toContainText(copy.updates.errorMonitoring);
  await expect(monitoring).toHaveAttribute("aria-checked","true");
  await page.evaluate(()=>{window.failToggle=false;window.holdToggle=true;});await monitoring.click();
  await expect(monitoring).toBeDisabled();await expect(monitoring).toHaveAttribute("aria-busy","true");
  await page.evaluate(()=>{window.holdToggle=false;window.releaseToggle();});
  await expect(monitoring).toHaveAttribute("aria-checked","false");await expect(monitoring).toBeEnabled();
  await monitoring.click();await expect(monitoring).toHaveAttribute("aria-checked","true");
  const open=async(title:string)=>page.getByRole("button",{name:new RegExp("^"+title)}).click();
  const detail=page.getByRole("dialog",{name:"Mina",exact:true});
  const input=detail.getByRole("textbox",{name:locale==="en"?"Message Mina":"给 Mina 发消息",exact:true});
  const close=()=>detail.getByRole("button",{name:locale==="en"?"Close":"关闭",exact:true}).click();
  await open("Saved research report");await expect(detail.getByText("Saved research report",{exact:true})).toBeVisible();
  await expect(detail.getByText("Earlier research report",{exact:true})).toHaveCount(0);await input.fill("Unfinished latest report question");await close();
  await open("Earlier research report");await expect(detail.getByText("Earlier research report",{exact:true})).toBeVisible();
  await expect(input).toHaveValue("");await input.fill("Unfinished older report question");await close();
  await open("Saved research report");await expect(input).toHaveValue("Unfinished latest report question");await close();
  await open("Earlier research report");await expect(input).toHaveValue("Unfinished older report question");await close();
  await page.getByRole("button",{name:"Manager",exact:true}).click();await expect(ordinary).toHaveValue("Unfinished Manager question");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("retired-briefings.png"),fullPage:true});expect(errors).toEqual([]);
  const calls=await page.evaluate(()=>(window as typeof window & {calls:Array<{url:string;method?:string}>}).calls);
  expect(calls.filter(call=>call.url.startsWith("/api/manager/routines")&&["POST","PATCH","DELETE"].includes(call.method??"GET"))).toEqual([]);
  expect(calls.filter(call=>call.url==="/api/manager/conversations"&&call.method==="POST")).toEqual([]);
});