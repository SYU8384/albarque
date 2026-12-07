import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string, css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {UpdatesHistoryView} from "./src/components/manager-workspace/UpdatesHistoryView";
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import {initialWorkspace} from "./src/lib/sample-workspace";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";import ja from "./messages/ja.json";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const ticket={id:"10000000-0000-4000-8000-000000000901",role:"assistant",body:"Your Fever ticket is for Candlelight at 観世能楽堂 on November 7 at 17:30. Shall I add it to your calendar?",createdAt:"2026-11-07T00:00:00Z",calendarGap:{sourceId:"email",sourceTitle:"Your tickets for Candlelight",sourceVersion:"v1",event:{title:"Candlelight",startsAt:"2026-11-07T08:30:00Z",timeZone:"Asia/Tokyo",location:"観世能楽堂"},relatedLinks:[{url:"https://feverup.com/tickets/private",label:"Tickets",anchorText:"Fever ticket",placement:"summary",provenance:{kind:"source",sourceType:"email",sourceId:"email",sourceVersion:"v1"},verifiedAt:"2026-11-07T00:00:00Z"}]}};
const news={id:"news",role:"assistant",body:"The office accepted your report—that one is taken care of.",createdAt:"2026-11-08T00:00:00Z",updateFinding:{id:"f",summary:"The office accepted your report—that one is taken care of.",significance:"",nextStep:"",urgent:false,sources:[],dismissed:true}};
const old={...news,id:"older",createdAt:"2020-01-01T00:00:00Z",updateFinding:{...news.updateFinding,summary:"An older update is still here."}};
const state={conversationId:"feed",readAt:"2020-01-01",paused:false,available:true,dismissedEventIds:[]};
window.fetch=async(url,init)=>{const u=String(url);
 if(u.includes("/history?message="))return Response.json({messages:[ticket]});
 if(u.includes("/history?before="))return Response.json({conversationId:"feed",readAt:state.readAt,messages:[old],nextCursor:null});
 if(u.includes("/history"))return Response.json({conversationId:"feed",readAt:state.readAt,messages:[news,ticket],nextCursor:"2026-11-07T00:00:00Z|"+ticket.id});
 if(u.includes("/ticket-calendar")&&init?.method==="POST"){window.lastCalendarRequest=JSON.parse(init.body);return Response.json({saved:true});}
 if(u.includes("/ticket-calendar"))return Response.json({suggestion:ticket.calendarGap.event,revision:"v1"});
 if(u.includes("/chat-runs")&&init?.method==="POST"){window.lastManagerRequest=JSON.parse(init.body);return Response.json({run:{id:"run",conversationId:"feed",clientTurnId:window.lastManagerRequest.clientTurnId,status:"succeeded",updatedAt:"2026-11-08"}});}
 if(u.includes("/chat-runs"))return Response.json({runs:[]});
 if(u.includes("/manager/updates"))return Response.json(state);
 return Response.json({});};
const manager={assistantName:"Alex",userId:"fixture",workspace:initialWorkspace,updateWorkspaceState:()=>{}};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en}><ManagerWorkspaceContext.Provider value={manager}><UpdatesHistoryView /></ManagerWorkspaceContext.Provider></NextIntlClientProvider>);
`},bundle:true,write:false,outdir:"out",platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"css"},define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},plugins:[{name:"fixture",setup(b){
 b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
 b.onResolve({filter:/InboxRouteSurface$/},()=>({path:"email",namespace:"fixture"}));
 b.onResolve({filter:/^next\/dynamic$/},()=>({path:"dynamic",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({loader:"tsx",resolveDir:process.cwd(),contents:path==="manager"?`import React from "react";export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;`:path==="email"?`export const InboxRouteSurface=()=> <div><h3>Original ticket email</h3><p>Sat 07 Nov – 05:30 PM · 観世能楽堂</p></div>;`:path==="link"?`export default function Link({children,...props}){return <a {...props}>{children}</a>}`:path==="navigation"?`export const useRouter=()=>({push:()=>{},replace:()=>{}});export const usePathname=()=>"/updates";export const useSearchParams=()=>new URLSearchParams(location.search);`:`import React from "react";export default function dynamic(load){const Lazy=React.lazy(()=>load().then(Component=>({default:Component})));return props=><React.Suspense fallback={null}><Lazy {...props}/></React.Suspense>}`}));
 }}]});
 script=result.outputFiles.find(file=>file.path.endsWith(".js"))!.text;
 css+=result.outputFiles.find(file=>file.path.endsWith(".css"))?.text??"";
});
for(const locale of ["en","ja","zh-CN"])for(const width of [390,1280])test("update chat "+locale+" "+width,async({page})=>{
 await page.setViewportSize({width,height:900});
 await page.route("https://updates.fixture/**",route=>route.fulfill({contentType:"text/html",body:'<style>'+css+'</style><div id="root"></div>'}));
 await page.goto("https://updates.fixture/updates?locale="+locale);await page.addScriptTag({content:script});
 await expect(page.getByText("The office accepted your report—that one is taken care of.")).toBeVisible();
 await page.locator(".om-update-message-card").filter({hasText:"Fever ticket"}).click();
 const dialog=page.getByRole("dialog",{name:"Alex",exact:true});await expect(dialog).toBeVisible();
 await expect(dialog.getByRole("link",{name:"Fever ticket",exact:true})).toHaveAttribute("href","https://feverup.com/tickets/private");
 await expect(dialog.getByText("Paste an image here",{exact:true})).toHaveCount(0);await expect(dialog.getByText(/Adjust with/)).toHaveCount(0);
 const input=dialog.getByRole("textbox");await input.fill("Please use 19:00 as the end time");
 await dialog.getByRole("button",{name:"Your tickets for Candlelight",exact:true}).click();
 await expect(dialog.getByText("Original ticket email")).toBeVisible();
 await dialog.getByRole("button",{name:/Alex/}).click();await expect(input).toHaveValue("Please use 19:00 as the end time");
 await expect.poll(()=>dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 const send=locale==="ja"?"メッセージを送信":locale==="zh-CN"?"发送消息":"Send message";
 await dialog.getByRole("button",{name:send,exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).lastManagerRequest?.userMessage)).toBe("Please use 19:00 as the end time");
 expect((await page.evaluate(()=>(window as any).lastManagerRequest)).replyToMessageId).toBe("10000000-0000-4000-8000-000000000901");
 await expect(input).toHaveValue("");
 await input.fill("Keep this separate draft");
 const action=locale==="ja"?"カレンダーに追加":locale==="zh-CN"?"添加到日历":"Add to calendar";
 await dialog.getByRole("button",{name:action,exact:true}).click();
 expect(await page.evaluate(()=>(window as any).lastCalendarRequest)).toBeUndefined();
 const end=locale==="ja"?"終了時刻":locale==="zh-CN"?"结束时间":"End time";
 await dialog.getByLabel(end,{exact:true}).fill("2026-11-07T19:00");
 const confirm=locale==="ja"?"確認して追加":locale==="zh-CN"?"确认并添加":"Confirm and add";
 await dialog.getByRole("button",{name:confirm,exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).lastCalendarRequest)).toEqual({endsAt:"2026-11-07T10:00:00.000Z",revision:"v1"});
 await expect(input).toHaveValue("Keep this separate draft");
 expect((await page.evaluate(()=>(window as any).lastManagerRequest)).userMessage).toBe("Please use 19:00 as the end time");
 await test.info().attach("updates-chat",{body:await page.screenshot({path:"artifacts/previews/updates-chat-"+locale+"-"+width+".png"}),contentType:"image/png"});
});
test("all history loads older dismissed publications",async({page})=>{
 await page.route("https://updates.fixture/**",route=>route.fulfill({contentType:"text/html",body:'<style>'+css+'</style><div id="root"></div>'}));
 await page.goto("https://updates.fixture/updates");await page.addScriptTag({content:script});
 await page.getByRole("button",{name:"Load older updates"}).click();
 await expect(page.getByText("An older update is still here.")).toBeVisible();
 await expect(page.getByText("The office accepted your report—that one is taken care of.")).toBeVisible();
 await expect(page.getByRole("button",{name:"Load older updates"})).toHaveCount(0);
});
